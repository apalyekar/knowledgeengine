import { answer } from "@/lib/answer/answer";
import { detectLanguageDetail } from "@/lib/answer/language";
import { API_ERRORS } from "@/lib/copy/api";
import { ANSWER_COPY } from "@/lib/copy/answer";
import { ws } from "@/lib/db/paths";
import { getStore } from "@/lib/db/store";
import { Kb, Unit } from "@/lib/domain/schemas";
import { getGuard } from "@/lib/guardrails/guard";
import { getAnswerTrace } from "@/lib/obs/traceRead";
import { loadSnapshot, type Snapshot } from "@/lib/retrieval/cache";
import { reviewOfflineIds } from "@/lib/retrieval/reviewServing";
import { retrieve } from "@/lib/retrieval/retrieve";
import { UNCLASSIFIED_CATEGORY } from "@/lib/risk/classify";
import { getActivePolicy } from "@/lib/risk/policy";
import { ruleTier } from "@/lib/risk/rules";
import { AiCapError } from "@/lib/workspace/usage";
import { ApiError, apiJson, dailyLimit, upstreamUnavailable } from "./errors";
import { channelConfigFor, limitAnswers, requireTraceAccess, resolveChannel, withApi, type ApiCaller } from "./handler";
import type { ApiChannel } from "./keys";
import { presentAnswer } from "./present";
import { AnswerBody, SearchBody, type SearchResponse, type UnitResponse } from "./schemas";

const UNIT_ID = /^u_[A-Za-z0-9_-]{1,160}$/;
const TRACE_ID = /^tr_[a-f0-9]{24}$/;
const DEFAULT_SEARCH_LIMIT = 5;

function kbFrom(value: string): Kb {
  const parsed = Kb.safeParse(value);
  if (!parsed.success) throw new ApiError(404, API_ERRORS.unknownKb, "not_found");
  return parsed.data;
}

const personaFor = (caller: ApiCaller) => (caller.kind === "key" ? `api:${caller.key.id}` : caller.session.personaId);

/**
 * POST /answer and /kb/{kb}/answer (spec 7.14). Routes to the right knowledge base unless the path names one,
 * then answers through the same engine as the app's channels. Abstention is 200. The daily cap is 429 and an
 * upstream failure 503, each with Retry-After and never with answer text.
 */
export function answerEndpoint() {
  return withApi<typeof AnswerBody, { kb?: string }>({ body: AnswerBody }, async ({ caller, wsId, body, params }) => {
    const kb = params.kb === undefined ? undefined : kbFrom(params.kb);
    const channel = resolveChannel(caller, body.channel);
    limitAnswers(wsId);
    const result = await answer(
      {
        question: body.question,
        channel,
        language: body.language ?? "auto",
        ...(kb ? { kb } : {}),
        ...(body.history ? { history: body.history } : {}),
      },
      { wsId, personaId: personaFor(caller), channelConfig: channelConfigFor(caller, channel, body.options) },
    );
    if (result.error === "ai_cap") throw dailyLimit(result.language);
    if (result.error) throw upstreamUnavailable(result.language);
    return apiJson(presentAnswer(result, channel));
  });
}

/**
 * POST /kb/{kb}/search: ranked published units without generation. The risk rule floor runs first: urgent safety
 * and required process questions get no results, only `risk` and `handoff`. Other questions are screened and
 * scrubbed of personal details before retrieval, like an answer. Member keys never receive guided tasks or stale flags.
 */
export function searchEndpoint() {
  return withApi<typeof SearchBody, { kb: string }>({ body: SearchBody }, async ({ caller, wsId, body, params }) => {
    const kb = kbFrom(params.kb);
    const channel = resolveChannel(caller, undefined);
    const question = body.question.trim();
    const language = body.language === "en" || body.language === "es" ? body.language : detectLanguageDetail(question).language;
    // Spec 7.17a: classify before retrieval. The deterministic rule floor (no AI call) catches urgent safety and
    // required process questions; they get no ranked units, only the route and the approved script to serve.
    const process = await approvedProcess(wsId, question, language, channel);
    if (process) {
      const response: SearchResponse = { kb, language, belowThreshold: true, results: [], ...process };
      return response;
    }
    let screened: { blocked: boolean };
    let scrubbed: { text: string };
    try {
      [screened, scrubbed] = await Promise.all([getGuard().screenPrompt(question, wsId), getGuard().deidentify(question, wsId)]);
    } catch (e) {
      // Fails closed: a question that could not be screened is not searched.
      if (e instanceof AiCapError) throw e;
      throw upstreamUnavailable(language);
    }
    if (screened.blocked) {
      const blocked: SearchResponse = { kb, language, belowThreshold: true, results: [], risk: null, handoff: null, notice: ANSWER_COPY.blocked[language] };
      return blocked;
    }
    const found = await retrieve(wsId, { text: scrubbed.text.trim() || question, kb, language });
    const member = channel === "member";
    const results = found.candidates
      .filter((c) => c.unit.published && (!member || c.unit.type !== "task"))
      .sort((a, b) => b.rerankScore - a.rerankScore)
      .slice(0, body.limit ?? DEFAULT_SEARCH_LIMIT)
      .map((c) => {
        const p = c.unit.published!;
        const row: SearchResponse["results"][number] = {
          unitId: c.unit.id,
          version: p.version,
          type: c.unit.type,
          title: p.title,
          summary: p.summary,
          score: Math.round(c.rerankScore * 1000) / 1000,
        };
        if (!member) row.stale = c.unit.servingState === "stale";
        return row;
      });
    const response: SearchResponse = { kb, language, belowThreshold: found.belowThreshold, results, risk: null, handoff: null };
    return response;
  });
}

/** Spec 7.17a fallbacks when the policy has no route for a category, matching the answer engine. */
const URGENT_ROUTE = "Crisis warm transfer";
const HANDOFF_ROUTE = "Supervisor";

/** The unit id of a policy script in the asked language, when that variant is published; else the policy's id. */
function scriptVariant(snapshot: Snapshot, id: string, language: "en" | "es"): string {
  const base = snapshot.units.find((u) => u.id === id);
  if (!base || base.language === language) return id;
  return snapshot.units.find((u) => u.variantGroupId === base.variantGroupId && u.language === language)?.id ?? id;
}

/**
 * The rule floor for search: an R3 or R4 rule match returns the risk and handoff a caller needs to route the
 * question, in the channel's shape (member keys get no tier codes or task ids). Null for anything else.
 */
async function approvedProcess(
  wsId: string,
  question: string,
  language: "en" | "es",
  channel: ApiChannel,
): Promise<Pick<SearchResponse, "risk" | "handoff"> | null> {
  const policy = await getActivePolicy(wsId);
  const rule = ruleTier(question, policy, language);
  if (!rule || (rule.tier !== "R3" && rule.tier !== "R4")) return null;
  const urgent = rule.tier === "R4";
  const routable = !!rule.category && rule.category !== "safety" && rule.category !== "member_specific" && !!policy.categoryMap[rule.category];
  const category = urgent ? "safety" : routable ? rule.category! : UNCLASSIFIED_CATEGORY;
  const map = policy.categoryMap[category] ?? (urgent ? undefined : policy.categoryMap[UNCLASSIFIED_CATEGORY]);
  let scriptUnitId = map?.scriptUnitId ?? "";
  let taskUnitId = map?.taskUnitId;
  try {
    const snapshot = await loadSnapshot(wsId);
    if (scriptUnitId) scriptUnitId = scriptVariant(snapshot, scriptUnitId, language);
    if (taskUnitId) taskUnitId = scriptVariant(snapshot, taskUnitId, language);
  } catch {
    // The policy ids still route the caller.
  }
  const routeTo = map?.routeTo ?? (urgent ? URGENT_ROUTE : HANDOFF_ROUTE);
  if (channel === "member") {
    return { risk: { level: urgent ? "urgent" : "handoff", category }, handoff: { routeTo, scriptUnitId } };
  }
  return {
    risk: { tier: rule.tier, category, decidedBy: "rule", expedited: !urgent && rule.expedited },
    handoff: { routeTo, scriptUnitId, ...(taskUnitId && channel === "advocate" ? { taskUnitId } : {}) },
  };
}

/** GET /units/{unitId}: the published version only. Drafts, retired units and working copies are never returned. */
export function unitEndpoint() {
  return withApi<undefined, { id: string }>({}, async ({ caller, wsId, params }) => {
    const channel = resolveChannel(caller, undefined);
    if (!UNIT_ID.test(params.id)) throw new ApiError(400, API_ERRORS.badUnitId, "invalid_request");
    const parsed = Unit.safeParse(await getStore().get<unknown>(ws(wsId).unit(params.id)));
    if (!parsed.success || !parsed.data.retrievable || !parsed.data.published) {
      throw new ApiError(404, API_ERRORS.unitNotFound, "not_found");
    }
    const u = parsed.data;
    const p = u.published!;
    // A piece the review or expiry rules stopped serving is not served here either (decision log 2026-12-01).
    const policy = await getActivePolicy(wsId);
    if ((await reviewOfflineIds(wsId, [{ ...u, id: params.id }], policy.categoryMap)).size > 0) {
      throw new ApiError(404, API_ERRORS.unitNotFound, "not_found");
    }
    if (channel === "member" && u.type === "task") throw new ApiError(403, API_ERRORS.tasksNotForMembers, "forbidden");
    const response: UnitResponse = {
      unitId: params.id,
      version: p.version,
      type: u.type,
      kb: u.kb,
      language: u.language,
      title: p.title,
      summary: p.summary,
      body: p.body,
      publishedAt: p.publishedAt,
    };
    if (channel !== "member") response.stale = u.servingState === "stale";
    return response;
  });
}

/** GET /traces/{traceId}: the full trace of an answer, for admin keys and Platform Admin sessions only. */
export function traceEndpoint() {
  return withApi<undefined, { id: string }>({}, async ({ caller, wsId, params }) => {
    requireTraceAccess(caller);
    if (!TRACE_ID.test(params.id)) throw new ApiError(400, API_ERRORS.badTraceId, "invalid_request");
    const trace = await getAnswerTrace(wsId, params.id);
    if (!trace) throw new ApiError(404, API_ERRORS.traceNotFound, "not_found");
    // Always present: true for a sample trace that came with the seed, not an answer given in this workspace.
    return { ...trace, sample: trace.sample === true };
  });
}
