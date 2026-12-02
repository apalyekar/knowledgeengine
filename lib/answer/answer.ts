import { z } from "zod";
import { getAi } from "@/lib/ai/ai";
import { withDeadline } from "@/lib/ai/deadline";
import { UpstreamError } from "@/lib/ai/errors";
import { HttpError } from "@/lib/auth/guard";
import { ANSWER_COPY, CRISIS_FALLBACK, HANDOFF_FALLBACK, TRACE_COPY } from "@/lib/copy/answer";
import { GAP_TRACE } from "@/lib/copy/gaps";
import { isGapOutcome, recordGap } from "@/lib/gaps/gaps";
import { ws } from "@/lib/db/paths";
import { getStore } from "@/lib/db/store";
import { Kb, type Handoff, type Intent, type Source, type Trace, type TraceStep, type Unit } from "@/lib/domain/schemas";
import { getGuard } from "@/lib/guardrails/guard";
import { startTrace, type TraceBuilder } from "@/lib/obs/trace";
import { AnswerSchema, buildAnswerPrompt, type AnswerOutput } from "@/lib/prompts/answer";
import { publishedText, toPromptUnit, type PromptUnit } from "@/lib/prompts/core";
import { resolveChannelConfig, type ChannelConfig } from "@/lib/prompts/channel";
import { REWRITE_PROMPT_VERSION, REWRITE_SYSTEM, RewriteSchema, rewriteUser, type HistoryTurn } from "@/lib/prompts/rewrite";
import { bm25Terms } from "@/lib/retrieval/bm25";
import { loadSnapshot, type Snapshot, type UnitWithId } from "@/lib/retrieval/cache";
import { applyReviewRules, reviewOfflineIds } from "@/lib/retrieval/reviewServing";
import { retrieve, type Candidate, type RetrievalResult } from "@/lib/retrieval/retrieve";
import { routeKbTraced } from "@/lib/retrieval/router";
import { UNCLASSIFIED_CATEGORY, classifyRiskTraced } from "@/lib/risk/classify";
import { decideRisk, tierRank, type RiskDecision } from "@/lib/risk/decide";
import { getActivePolicy, type ActivePolicy } from "@/lib/risk/policy";
import { ruleTier } from "@/lib/risk/rules";
import { getThresholds } from "@/lib/settings/thresholds";
import { AiCapError } from "@/lib/workspace/usage";
import { SHOWCASE_ID } from "@/lib/workspace/workspace";
import { abstainMessage, followsDecline, repeatAbstainMessage, SUGGESTION_REASONS, type AbstainReason } from "./abstain";
import { detectLanguageDetail } from "./language";
import { normalizeDashes, renderScript, renderTask, wordCount, type RenderedScript, type RenderedTask } from "./render";
import { buildSuggestions, type Suggestion } from "./suggestions";

export type { ChannelConfig } from "@/lib/prompts/channel";
export type { AbstainReason } from "./abstain";
export type { Suggestion } from "./suggestions";

/**
 * Overall time budget for one answer, shared by every upstream call and retry inside it (the member pending
 * copy promises up to a minute; the answer route allows 60 seconds).
 */
export const ANSWER_DEADLINE_MS = 50_000;

/** Spec 7.15: questions are limited to 4 KB. */
export const MAX_QUESTION_BYTES = 4096;
const MAX_HISTORY_TEXT = 4000;

export const AnswerRequestSchema = z.object({
  question: z.string(),
  channel: z.enum(["advocate", "member", "external"]),
  language: z.enum(["auto", "en", "es"]).optional(),
  kb: Kb.optional(),
  history: z
    .array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().max(MAX_HISTORY_TEXT) }))
    .max(20)
    .optional(),
  options: z
    .object({
      maxWords: z.number().int().positive().optional(),
      includeScripts: z.boolean().optional(),
      includeTask: z.boolean().optional(),
      readingLevel: z.literal("plain").optional(),
    })
    .optional(),
});

export type AnswerRequest = {
  question: string;
  channel: ChannelConfig["channel"];
  language?: "auto" | "en" | "es";
  kb?: Kb;
  history?: HistoryTurn[];
  options?: Partial<ChannelConfig>;
};

export type AnswerCitation = { unitId: string; version: number; title: string; sourceOfRecord: string | null; quote: string };
/** `decidedBy: "guardrail"` when the input screen found possible danger or harm that the rules missed. */
export type AnswerRisk = { tier: RiskDecision["tier"]; category?: string; decidedBy: RiskDecision["decidedBy"] | "guardrail"; expedited: boolean };
export type AnswerHandoff = { routeTo: string; scriptUnitId: string; taskUnitId?: string };

/** Spec 7.14 response plus `risk` and `handoff` (7.17a). `error` tells the API which status to return. */
export type AnswerResponse = {
  traceId: string;
  kb: Kb | null;
  language: "en" | "es";
  abstained: boolean;
  abstainReason?: AbstainReason;
  answer: string;
  citations: AnswerCitation[];
  scripts: RenderedScript[];
  task: RenderedTask | null;
  confidence: { retrieval: number | null; grounding: number | null };
  stale: boolean;
  risk: AnswerRisk | null;
  handoff: AnswerHandoff | null;
  /** A calm note shown with the answer, for example an English answer to a Spanish question. */
  notice?: string;
  /** Set when no answer could be produced: `ai_cap` (429), `upstream` (503) or `internal` (503). */
  error?: "ai_cap" | "upstream" | "internal";
  /**
   * The app's own channels only: topics with approved answers to tap after a decline for lack of an approved
   * answer (never for R2 to R4, handoffs or urgent safety). Built from approved content, never generated.
   */
  suggestions?: Suggestion[];
  /** The member chat only: this decline follows another one, so the shorter repeat line is used. */
  repeat?: true;
};

type Lang = "en" | "es";

/** Everything learned during one answer, for the response and the trace. */
type Run = {
  wsId: string;
  trace: TraceBuilder;
  config: ChannelConfig;
  language: Lang;
  /** The language was detected (not given) and the call was close, so a matched policy phrase may settle it. */
  languageClose: boolean;
  kb: Kb | null;
  risk: AnswerRisk | null;
  versions: Record<string, string>;
  model?: string;
  scores: Record<string, number>;
  snapshot?: Snapshot;
  policy?: ActivePolicy;
  /** The scrubbed standalone question and its retrieval embedding, for the gaps queue (spec 7.17a). */
  gap?: { question: string; embedding?: number[] };
  /**
   * A check or rendering step failed (not the knowledge): the decline keeps its user facing reason, but it is not
   * a knowledge gap, so an outage never fills the gaps queue.
   */
  failed?: boolean;
  /** The highest rule floor match so far. An R3 match is served as a handoff even when a later step fails. */
  floor?: RiskDecision | null;
  /** The caller shows topics to tap after a decline (the app's own channels, not the API). */
  offerSuggestions: boolean;
  /** The latest history turn is a decline, so another decline is a second one in a row. */
  followsDecline: boolean;
};

/** Saving a declined question to the gaps queue never holds an answer back longer than this. */
const GAP_RECORD_TIMEOUT_MS = 2000;

const ref = (id: string, version: number) => `${id}@${version}`;

/** Validates the request; throws a 400 HttpError with plain copy. */
function parseRequest(req: AnswerRequest): z.infer<typeof AnswerRequestSchema> {
  const parsed = AnswerRequestSchema.safeParse(req);
  if (!parsed.success) throw new HttpError(400, ANSWER_COPY.emptyQuestion);
  const question = parsed.data.question.trim();
  if (!/[\p{L}\p{N}]/u.test(question)) throw new HttpError(400, ANSWER_COPY.emptyQuestion);
  if (Buffer.byteLength(question, "utf8") > MAX_QUESTION_BYTES) throw new HttpError(400, ANSWER_COPY.tooLong);
  return { ...parsed.data, question };
}

/**
 * Answers one question (spec 9.3 with 7.10 step 00 and 7.17a). Order: rule floor (an urgent safety match
 * short circuits before anything else), input guardrail, PHI scrub, follow up rewrite, risk classifier (R3 and
 * R4 short circuit to approved scripts with no generation), router, retrieval and threshold, generation,
 * citation subset check, grounding check, then verbatim rendering with hash checks, R1 disclaimer attachment and
 * the R2 identity step. Every path returns a response with a `traceId`; a failed step ends in a safe abstention
 * with the failed step in the trace. Throws only for an invalid request (400).
 */
export async function answer(
  req: AnswerRequest,
  ctx: { wsId: string; personaId?: string; channelConfig: ChannelConfig; offerSuggestions?: boolean },
): Promise<AnswerResponse> {
  const input = parseRequest(req);
  const config = resolveChannelConfig(ctx.channelConfig.channel, { ...ctx.channelConfig, ...(input.options ?? {}) });
  const explicit = input.language === "en" || input.language === "es";
  const detected = detectLanguageDetail(input.question);
  const language: Lang = explicit ? (input.language as Lang) : detected.language;
  const trace = startTrace({
    workspaceId: ctx.wsId,
    channel: config.channel,
    persona: ctx.personaId ?? "api",
    question: ANSWER_COPY.questionNotStored,
    language,
    kb: input.kb ?? "none",
  });
  const run: Run = {
    wsId: ctx.wsId,
    trace,
    config,
    language,
    languageClose: !explicit && detected.close,
    kb: input.kb ?? null,
    risk: null,
    versions: {},
    scores: {},
    offerSuggestions: !!ctx.offerSuggestions && config.channel !== "external",
    followsDecline: followsDecline(input.history),
  };

  try {
    return await withDeadline(ANSWER_DEADLINE_MS, () => pipeline(run, input));
  } catch (e) {
    const kind: AnswerResponse["error"] = e instanceof AiCapError ? "ai_cap" : e instanceof UpstreamError ? "upstream" : "internal";
    if (kind === "internal") console.error("Answer failed", trace.traceId, e instanceof Error ? e.name : "error");
    // A step failed before risk was decided (for example the input screen or the personal information scrub),
    // but the deterministic rule floor already matched R3: the approved handoff needs no AI, so it is served.
    // R4 never gets here, it returns before any of those calls.
    if (!run.risk && run.floor?.tier === "R3" && run.policy) {
      trace.note("answer", "error", TRACE_COPY.failedBeforeRisk);
      try {
        return await handoff(run, normalizeRisk(run.floor, run.policy));
      } catch {
        // Fall through to the unavailable copy, which carries the emergency and crisis lines.
      }
    }
    trace.note("answer", "error", kind === "ai_cap" ? TRACE_COPY.capReached : TRACE_COPY.failed);
    return abstain(run, kind === "ai_cap" ? "ai_cap" : "error", { error: kind });
  }
}

async function pipeline(run: Run, input: z.infer<typeof AnswerRequestSchema>): Promise<AnswerResponse> {
  const { wsId, trace } = run;
  const policy = await getActivePolicy(wsId);
  run.policy = policy;
  run.versions.riskPolicy = String(policy.version);

  // 00a. Rule floor on the raw question. Deterministic and local: an urgent safety match bypasses everything else.
  const rawRule = ruleTier(input.question, policy, run.language);
  trace.note(
    "risk.rules",
    "ok",
    rawRule ? TRACE_COPY.ruleMatch(rawRule.tier, rawRule.category ?? "") : TRACE_COPY.noRuleMatch,
  );
  if (rawRule) adoptRuleLanguage(run, rawRule);
  run.floor = rawRule;
  if (rawRule?.tier === "R4") return handoff(run, normalizeRisk(rawRule, policy));

  // Input guardrail (Model Armor prompt screen, failing closed) and PHI scrub run side by side: both read the raw
  // text. The question is screened on its own and routed by its findings. The history (every turn, whatever its
  // role, since a client can send any turn it likes) is screened separately and only blocks for injection style
  // findings: an approved crisis script or an earlier crisis turn trips the responsible AI filters and must not
  // pin every later question to the safety script. Risk carried in history is covered by the rule floor and the
  // classifier on the rewrite.
  const history = (input.history ?? []).slice(-4);
  const screenStep = (name: string, text: string) =>
    trace.step(
      name,
      () => getGuard().screenPrompt(text, wsId),
      (r) => (r.blocked ? { status: "blocked", detail: TRACE_COPY.inputBlocked(r.findings.join(", ")) } : { detail: TRACE_COPY.inputClean }),
    );
  const [screenResult, historyResult, scrubResult] = await Promise.allSettled([
    screenStep("guardrail.input", input.question),
    history.length ? screenStep("guardrail.history", history.map((t) => t.text).join("\n")) : Promise.resolve(null),
    scrubQuestion(run, input.question, history),
  ]);
  if (scrubResult.status === "fulfilled") trace.set({ question: scrubResult.value.question });
  if (screenResult.status === "rejected") throw screenResult.reason;
  const screen = screenResult.value;
  if (screen.blocked) {
    // Possible self harm or danger the rules missed goes to the safety script, never to "ask again"; other
    // harmful content goes to a person; prompt injection and the like keep the blocked copy.
    const kind = blockKind(screen.findings);
    if (kind === "safety") {
      return handoff(run, { tier: "R4", category: "safety", confidence: 1, decidedBy: "rule", expedited: false }, "guardrail");
    }
    if (kind === "person") {
      return handoff(run, { tier: "R3", category: UNCLASSIFIED_CATEGORY, confidence: 1, decidedBy: "rule", expedited: false }, "guardrail");
    }
    return abstain(run, "blocked");
  }
  if (historyResult.status === "rejected") throw historyResult.reason;
  if (historyResult.value && historyBlocks(historyResult.value.findings)) return abstain(run, "blocked");
  if (scrubResult.status === "rejected") throw scrubResult.reason;
  const scrub = scrubResult.value;

  // 0. Follow up rewrite (only with history). Retrieval and generation use the standalone question.
  let question = scrub.question;
  if (scrub.history.length) {
    question = await rewrite(run, scrub.question, scrub.history);
  } else {
    trace.note("rewrite", "ok", TRACE_COPY.noHistory);
  }

  // 00b. Risk on both the question as asked and the rewrite, so a crafted history cannot launder a risky
  // follow up: the rule floor runs on the raw, scrubbed and rewritten text, and the classifier sees the scrubbed
  // question and the rewrite together in one call (mixed questions take the highest tier).
  const rule = [rawRule, ruleTier(scrub.question, policy, run.language), ruleTier(question, policy, run.language)].reduce<RiskDecision | null>(
    (best, r) => (r && (!best || tierRank(r.tier) > tierRank(best.tier)) ? r : best),
    null,
  );
  run.floor = rule;
  if (rule?.tier === "R4") return handoff(run, normalizeRisk(rule, policy));
  const classifyText = question === scrub.question ? question : `${scrub.question}\n${question}`;

  // Routing and retrieval start alongside the classifier and are thrown away for R3 and R4. Nothing here
  // writes to the trace until it is used; its AI calls are counted as usual.
  const speculative = settle(prepareRetrieval(run, input.kb, question));
  let model: RiskDecision | null = null;
  try {
    const classified = await classifyRiskTraced(classifyText, policy, wsId, { rule });
    trace.add(classified.step);
    model = classified.decision;
  } catch (e) {
    // With a rule match the rule decides anyway, so the daily cap must not stop a required handoff.
    if (!(e instanceof AiCapError) || !rule) throw e;
    trace.note("risk.classify", "error", TRACE_COPY.classifierCapped);
  }
  const decision = normalizeRisk(model ? decideRisk(rule, model) : rule!, policy);
  run.risk = toRisk(decision);
  trace.note("risk", "ok", TRACE_COPY.riskDecided(decision.tier, decision.category, decision.decidedBy === "rule" ? "policy rules" : "classifier"));
  if (tierRank(decision.tier) >= tierRank("R3")) {
    trace.note("speculative", "ok", TRACE_COPY.speculativeDiscarded);
    return handoff(run, decision);
  }

  // 1. Router result (or the caller's knowledge base).
  const prepared = await speculative;
  if (!prepared.ok) throw prepared.error;
  const { routerStep } = prepared.value;
  let kb = prepared.value.kb;
  if (kb === "none") {
    trace.add({ ...routerStep, status: "abstain", detail: `${routerStep.detail} ${TRACE_COPY.outOfScope}` });
    return abstain(run, "out_of_scope");
  }
  trace.add(routerStep);
  run.kb = kb;
  trace.set({ kb });

  // 2 to 7. Retrieval over published units, then the threshold.
  if (prepared.value.retrieveError !== undefined || !prepared.value.retrieval) {
    trace.add({ name: "retrieve", startedAt: prepared.value.retrieveStartedAt, ms: prepared.value.retrieveMs, status: "error", detail: TRACE_COPY.failed });
    throw prepared.value.retrieveError ?? new Error("Retrieval returned nothing.");
  }
  let retrieval: RetrievalResult = prepared.value.retrieval;
  run.gap = { question, embedding: retrieval.queryEmbedding };
  for (const s of retrieval.steps) trace.add(s);
  run.scores.retrieval = retrieval.topScore;
  const { retrievalMin, groundingMin } = await getThresholds(wsId);
  if (retrieval.belowThreshold || retrieval.candidates.length === 0) {
    trace.note("threshold", "abstain", TRACE_COPY.belowThreshold(retrieval.topScore, retrievalMin), { scores: { top: retrieval.topScore } });
    // The router can pick the wrong knowledge base for a question that names a process ("Why was my refill
    // denied?" reads like a coverage decision, while refill content lives in pharmacy). When the router chose,
    // the other knowledge base is searched once before abstaining.
    const other: Kb | null = input.kb ? null : kb === "pharmacy" ? "member_services" : "pharmacy";
    const fallback = other ? await retrieveFallback(run, other, question) : null;
    if (!fallback || !other) return abstain(run, "no_match", { retrieval: retrieval.topScore, decision });
    for (const s of fallback.steps) trace.add(s);
    trace.note("router.fallback", "ok", TRACE_COPY.kbFallback(kb, other, fallback.topScore), { scores: { top: fallback.topScore } });
    retrieval = fallback;
    kb = other;
    run.kb = kb;
    run.scores.retrieval = retrieval.topScore;
    trace.set({ kb });
  }
  trace.note("threshold", "ok", TRACE_COPY.aboveThreshold(retrieval.topScore, retrievalMin), { scores: { top: retrieval.topScore } });

  // Graph neighbours (required disclaimers) are kept whatever their score of 0. Only published copies are read.
  const byRef = new Map<string, Candidate>();
  for (const c of retrieval.candidates) if (c.unit.published) byRef.set(ref(c.unit.id, c.unit.published.version), c);
  const promptUnits = retrieval.candidates.map((c) => toPromptUnit(c.unit)).filter((u): u is PromptUnit => !!u);
  // No answer time translation (decision log): with English stand ins the answer is written in English.
  const answerLanguage: Lang = retrieval.languageFallback ? "en" : run.language;

  // Generation.
  const prompt = buildAnswerPrompt({ tier: decision, policy, channel: run.config, units: promptUnits, language: answerLanguage, question });
  Object.assign(run.versions, prompt.versions);
  const out = await trace.step(
    "generate",
    async () => {
      const r = await getAi().generate({ system: prompt.system, user: prompt.user, schema: AnswerSchema, temperature: 0.1, wsId });
      trace.addTokens(r.tokensIn, r.tokensOut);
      run.model = r.model;
      return r;
    },
    (r) => ({
      status: r.data.abstain ? "abstain" : "ok",
      detail: TRACE_COPY.generated(r.data.citations.length, r.data.abstain),
      scores: { tokensIn: r.tokensIn, tokensOut: r.tokensOut, words: wordCount(r.data.answer) },
      unitIds: r.data.citations.map((c) => ref(c.unitId, c.version)),
    }),
  );
  const data: AnswerOutput = out.data;
  if (data.abstain) {
    const reason: AbstainReason = data.abstainReason === "none" ? "insufficient_support" : data.abstainReason;
    return abstain(run, reason, { retrieval: retrieval.topScore, decision });
  }

  // Citation subset check (spec 7.11): every unitId@version must be in the retrieved set.
  const outside = data.citations.filter((c) => !byRef.has(ref(c.unitId, c.version)));
  const answerText = normalizeDashes(data.answer);
  if (data.citations.length === 0 || outside.length > 0 || !answerText) {
    trace.note(
      "guardrail.citations",
      "abstain",
      outside.length ? TRACE_COPY.citationsOutside(outside.map((c) => ref(c.unitId, c.version)).join(", ")) : TRACE_COPY.citationsMissing,
    );
    return abstain(run, "insufficient_support", { retrieval: retrieval.topScore, decision });
  }
  const modelCited = uniqueBy(data.citations.map((c) => ({ c, unit: byRef.get(ref(c.unitId, c.version))!.unit })), (x) => x.unit.id);
  const primaryArticle = missingPrimaryArticle(modelCited.map((x) => x.unit), retrieval.candidates, answerText);
  if (primaryArticle) trace.note("citations.primary", "ok", TRACE_COPY.primaryArticleAdded(ref(primaryArticle.unit.id, primaryArticle.unit.published!.version)));
  const cited = orderCitations(
    primaryArticle
      ? [...modelCited, { c: { unitId: primaryArticle.unit.id, version: primaryArticle.unit.published!.version, quote: "" }, unit: primaryArticle.unit }]
      : modelCited,
    retrieval.candidates,
  );
  trace.note("guardrail.citations", "ok", TRACE_COPY.citationsOk, { unitIds: cited.map((x) => ref(x.unit.id, x.unit.published!.version)) });

  // Grounding check against the cited units' published text (fails closed).
  let grounding: number;
  try {
    grounding = await trace.step(
      "guardrail.grounding",
      async () => {
        const facts = cited.map((x) => ({ id: x.unit.id, text: `${x.unit.published!.title}\n${publishedText(x.unit.published!)}` }));
        return (await getAi().checkGrounding(answerText, facts, answerLanguage, wsId)).score;
      },
      (score) => ({
        status: score >= groundingMin ? "ok" : "abstain",
        detail: score >= groundingMin ? TRACE_COPY.groundingOk(score, groundingMin) : TRACE_COPY.groundingLow(score, groundingMin),
        scores: { grounding: score },
      }),
    );
  } catch (e) {
    if (e instanceof AiCapError) throw e;
    trace.note("guardrail.grounding", "abstain", TRACE_COPY.groundingFailed);
    run.failed = true;
    return abstain(run, "insufficient_support", { retrieval: retrieval.topScore, decision });
  }
  run.scores.grounding = grounding;
  if (grounding < groundingMin) return abstain(run, "insufficient_support", { retrieval: retrieval.topScore, grounding, decision });

  // Verbatim rendering: required disclaimers (edges, and the R1 rule), the R2 identity step, chosen scripts, task.
  const snapshot = await snapshotOf(run);
  const required = requiredDisclaimers(snapshot, cited.map((x) => x.unit), retrieval.candidates, decision, kb, answerLanguage);
  const disclaimers: RenderedScript[] = [];
  for (const id of required) {
    const r = renderScript(snapshotUnit(snapshot, id));
    if (!r.ok) {
      const offline = (snapshot.offline ?? []).some((u) => u.id === id);
      trace.note(
        r.reason,
        "error",
        r.reason === "verbatim_hash_mismatch" ? TRACE_COPY.hashMismatch(id) : offline ? TRACE_COPY.disclaimerOffline(id) : TRACE_COPY.missingScriptNoFallback(id),
      );
      trace.note("guardrail.disclaimer", "abstain", TRACE_COPY.disclaimerWithheld);
      run.failed = true;
      return abstain(run, "insufficient_support", { retrieval: retrieval.topScore, grounding, decision });
    }
    disclaimers.push(r.script);
  }
  if (disclaimers.length) trace.note("guardrail.disclaimer", "ok", TRACE_COPY.disclaimerAttached(disclaimers.map((d) => ref(d.unitId, d.version)).join(", ")));
  else if (decision.tier === "R1") trace.note("guardrail.disclaimer", "ok", TRACE_COPY.disclaimerNone);

  const scripts: RenderedScript[] = [];
  let task: RenderedTask | null = null;
  let text = answerText;
  const r2 = decision.tier === "R2";
  if (r2) {
    const gate = identityGate(run, snapshot, policy);
    if (gate.task) task = gate.task;
    if (gate.script) scripts.push(gate.script);
    if (gate.copy) text = `${text}\n\n${gate.copy}`;
  }
  if (run.config.includeScripts) {
    for (const id of data.scriptIds) {
      const c = [...byRef.values()].find((x) => x.unit.id === id);
      if (!c || c.unit.published?.body.type !== "script") continue;
      if (scripts.some((s) => s.unitId === id) || disclaimers.some((s) => s.unitId === id)) continue;
      const r = renderScript(c.unit);
      if (r.ok) scripts.push(r.script);
      else trace.note(r.reason, "error", r.reason === "verbatim_hash_mismatch" ? TRACE_COPY.hashMismatch(id) : TRACE_COPY.missingScriptNoFallback(id));
    }
  }
  scripts.push(...disclaimers);
  if (!task && run.config.includeTask) {
    const chosen = [...byRef.values()].find((x) => x.unit.id === data.taskId)?.unit;
    task = renderTask(chosen) ?? cited.map((x) => renderTask(x.unit)).find((t) => t !== null) ?? null;
  }
  trace.note("render", "ok", TRACE_COPY.rendered(scripts.length, !!task), {
    unitIds: [...scripts.map((s) => ref(s.unitId, s.version)), ...(task ? [ref(task.unitId, task.version)] : [])],
  });

  // Final guard: the snapshot may be up to a cache lifetime old, so the cited and attached pieces are read again
  // in one call. A piece taken offline, retired or removed meanwhile (on any instance) means no answer: a missing
  // disclaimer withholds it, anything else declines. A failed read fails closed.
  const gone = await noLongerServed(wsId, [
    ...cited.map((x) => x.unit.id),
    ...scripts.map((s) => s.unitId),
    ...(task ? [task.unitId] : []),
  ], policy);
  if (gone.size) {
    const lostDisclaimer = disclaimers.some((d) => gone.has(d.unitId));
    const review = gone.byReview ?? new Set<string>();
    const other = [...gone].filter((id) => !review.has(id));
    if (other.length) trace.note("guardrail.serving", "abstain", TRACE_COPY.noLongerServed(other.join(", ")));
    if (review.size) trace.note("guardrail.serving", "abstain", TRACE_COPY.stoppedByReview([...review].join(", ")));
    if (lostDisclaimer) trace.note("guardrail.disclaimer", "abstain", TRACE_COPY.disclaimerWithheld);
    run.failed = true;
    return abstain(run, "insufficient_support", { retrieval: retrieval.topScore, grounding, decision });
  }

  const citations = await Promise.all(
    cited.map(async ({ c, unit }) => ({
      unitId: unit.id,
      version: unit.published!.version,
      title: unit.published!.title,
      sourceOfRecord: await sourceOfRecord(wsId, unit),
      quote: verifiedQuote(c.quote, unit),
    })),
  );
  const response: AnswerResponse = {
    traceId: trace.traceId,
    kb,
    language: run.language,
    abstained: false,
    answer: text,
    citations,
    scripts,
    task,
    confidence: { retrieval: retrieval.topScore, grounding },
    stale: cited.some((x) => x.unit.servingState === "stale"),
    risk: run.risk,
    handoff: null,
  };
  if (answerLanguage !== run.language) response.notice = ANSWER_COPY.languageNote[run.language];
  await finish(run, "answered", undefined, [...citations.map((c) => ref(c.unitId, c.version)), ...scripts.map((s) => ref(s.unitId, s.version))]);
  return response;
}

/** Share of an answer's words that a primary article must contain before it is cited for the answer. */
export const PRIMARY_ARTICLE_SUPPORT = 0.5;

/**
 * The same primary source on every channel (spec 7.12, acceptance 16). The model sometimes writes a member
 * answer from a staff task's Have ready lines and cites only the task, while the advocate answer cites the
 * article. When the answer cites no article, the highest ranked retrieved article is returned, to be cited as
 * well, but only when the reranker placed it above every unit the answer cites (so it is the most relevant
 * piece) and at least half of the answer's words appear in it (so the answer's facts come from it). It then goes
 * into the grounding check with the cited units, which must still pass. Retrieval does not depend on the
 * channel, so both channels make the same choice (decision log).
 */
export function missingPrimaryArticle<T extends { unit: UnitWithId }>(cited: UnitWithId[], candidates: T[], answerText: string): T | undefined {
  if (cited.some((u) => u.type === "article")) return undefined;
  const rank = (id: string) => {
    const i = candidates.findIndex((c) => c.unit.id === id);
    return i < 0 ? Number.MAX_SAFE_INTEGER : i;
  };
  const best = Math.min(...cited.map((u) => rank(u.id)));
  const article = candidates.find((c) => c.unit.type === "article" && c.unit.published?.body.type === "article");
  if (!article || rank(article.unit.id) > best) return undefined;
  const words = [...new Set(bm25Terms(answerText))];
  if (words.length === 0) return undefined;
  const text = new Set(bm25Terms(`${article.unit.published!.title}
${publishedText(article.unit.published!)}`));
  return words.filter((w) => text.has(w)).length / words.length >= PRIMARY_ARTICLE_SUPPORT ? article : undefined;
}

/** Retrieval in the other knowledge base, or null when it fails or also falls below the threshold. The cap is rethrown. */
async function retrieveFallback(run: Run, kb: Kb, question: string): Promise<RetrievalResult | null> {
  try {
    const r = await retrieve(run.wsId, { text: question, kb, language: run.language });
    if (r.belowThreshold || r.candidates.length === 0) {
      run.trace.note("router.fallback", "abstain", TRACE_COPY.kbFallbackNone(kb, r.topScore), { scores: { top: r.topScore } });
      return null;
    }
    return r;
  } catch (e) {
    if (e instanceof AiCapError) throw e;
    run.trace.note("router.fallback", "error", TRACE_COPY.failed);
    return null;
  }
}

type Prepared = {
  kb: Kb | "none";
  routerStep: TraceStep;
  retrieval?: RetrievalResult;
  retrieveError?: unknown;
  retrieveStartedAt: string;
  retrieveMs: number;
};

/**
 * Routes (unless the caller chose a knowledge base) and retrieves, without touching the trace. A router failure
 * other than the daily cap is handled inside the router; a retrieval failure is returned, not thrown, so the
 * caller records it as a step.
 */
async function prepareRetrieval(run: Run, kbGiven: Kb | undefined, question: string): Promise<Prepared> {
  let kb: Kb | "none";
  let routerStep: TraceStep;
  if (kbGiven) {
    kb = kbGiven;
    routerStep = { name: "router", startedAt: new Date().toISOString(), ms: 0, status: "ok", detail: TRACE_COPY.kbGiven(kbGiven) };
  } else {
    const intents = await getStore().list<Intent>(ws(run.wsId).intents());
    const routed = await routeKbTraced(question, intents, run.wsId);
    kb = routed.kb;
    routerStep = routed.step;
  }
  const retrieveStartedAt = new Date().toISOString();
  const t0 = Date.now();
  if (kb === "none") return { kb, routerStep, retrieveStartedAt, retrieveMs: 0 };
  try {
    const retrieval = await retrieve(run.wsId, { text: question, kb, language: run.language });
    return { kb, routerStep, retrieval, retrieveStartedAt, retrieveMs: Date.now() - t0 };
  } catch (e) {
    if (e instanceof AiCapError) throw e;
    return { kb, routerStep, retrieveError: e, retrieveStartedAt, retrieveMs: Date.now() - t0 };
  }
}

/** A promise that never rejects, so work that may be thrown away cannot cause an unhandled rejection. */
function settle<T>(p: Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> {
  return p.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
}

/**
 * Whether history findings block the question: injection, jailbreak, malicious links and unknown filters do;
 * responsible AI findings (an approved crisis script, an earlier upset turn) and sensitive data (scrubbed by DLP
 * before any model call) do not.
 */
export function historyBlocks(findings: string[]): boolean {
  return findings.some((f) => !(f === "rai" || f.startsWith("rai.") || f === "sdp"));
}

/**
 * What a blocked input screen means. Possible danger (the dangerous filter, or a responsible AI match of unknown
 * type) is treated as urgent safety; other responsible AI matches and unknown filters go to a person; prompt
 * injection, jailbreak, malicious links and the rest keep the blocked copy. Safety wins when findings mix.
 */
export function blockKind(findings: string[]): "safety" | "person" | "blocked" {
  if (findings.some((f) => f === "rai" || f === "rai.dangerous")) return "safety";
  if (findings.some((f) => f.startsWith("rai.") || f === "unspecified")) return "person";
  return "blocked";
}

/** De identifies the question and the history together. If the history cannot be split back safely it is dropped. */
async function scrubQuestion(run: Run, question: string, history: HistoryTurn[]): Promise<{ question: string; history: HistoryTurn[] }> {
  const SEP = "\n\n§§§\n\n";
  const joined = [question, ...history.map((t) => t.text)].join(SEP);
  const result = await run.trace.step(
    "guardrail.phi",
    () => getGuard().deidentify(joined, run.wsId),
    (r) => {
      const n = r.findings.reduce((a, f) => a + f.count, 0);
      return { detail: n ? TRACE_COPY.phiMasked(n) : TRACE_COPY.phiClean, scores: { masked: n } };
    },
  );
  const parts = result.text.split(SEP);
  if (parts.length !== history.length + 1) {
    if (history.length) run.trace.note("guardrail.phi", "error", TRACE_COPY.phiHistoryDropped);
    // Without a clean split the question part cannot be told apart, so scrub it on its own.
    if (!history.length) return { question: result.text.trim(), history: [] };
    const alone = await getGuard().deidentify(question, run.wsId);
    return { question: alone.text.trim(), history: [] };
  }
  return {
    question: parts[0].trim(),
    history: history.map((t, i) => ({ role: t.role, text: parts[i + 1] })),
  };
}

/** Rewrites a follow up into a standalone question. A model failure keeps the question as asked; the cap is rethrown. */
async function rewrite(run: Run, question: string, history: HistoryTurn[]): Promise<string> {
  run.versions.rewrite = REWRITE_PROMPT_VERSION;
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  try {
    const r = await getAi().generate({ system: REWRITE_SYSTEM, user: rewriteUser(question, history), schema: RewriteSchema, temperature: 0, wsId: run.wsId });
    run.trace.addTokens(r.tokensIn, r.tokensOut);
    const rewritten = r.data.question.trim().slice(0, 1000);
    if (!/[\p{L}\p{N}]/u.test(rewritten)) throw new UpstreamError("Empty rewrite.");
    run.trace.add({ name: "rewrite", startedAt, ms: Date.now() - t0, status: "ok", detail: TRACE_COPY.rewriteOk(rewritten) });
    return rewritten;
  } catch (e) {
    if (e instanceof AiCapError) throw e;
    run.trace.add({ name: "rewrite", startedAt, ms: Date.now() - t0, status: "error", detail: TRACE_COPY.rewriteFailed });
    return question;
  }
}

/**
 * A required process or urgent safety phrase written in the other language settles a close language call, so a
 * member who writes a Spanish crisis phrase gets the Spanish script even when word counts were even.
 */
function adoptRuleLanguage(run: Run, rule: RiskDecision): void {
  if (!run.languageClose || tierRank(rule.tier) < tierRank("R3")) return;
  const ruleLanguage = rule.ruleId?.split("/")[1];
  if ((ruleLanguage !== "en" && ruleLanguage !== "es") || ruleLanguage === run.language) return;
  run.language = ruleLanguage;
  run.trace.set({ language: ruleLanguage });
  run.trace.note("language", "ok", TRACE_COPY.languageFromRule(ruleLanguage));
}

/** Handoff categories: every policy category except the urgent safety and identity ones. */
const isHandoffCategory = (policy: ActivePolicy, c: string | undefined) =>
  !!c && c !== "safety" && c !== "member_specific" && !!policy.categoryMap[c];

/**
 * Makes a decision routable: R4 always routes to safety, and an R3 or higher with no category, or a category the
 * policy cannot route as a handoff, goes to a person as "unclassified" (classifier failure ruling).
 */
function normalizeRisk(d: RiskDecision, policy: ActivePolicy): RiskDecision {
  if (d.tier === "R4") return { ...d, category: "safety" };
  if (d.tier === "R3" && !isHandoffCategory(policy, d.category)) return { ...d, category: UNCLASSIFIED_CATEGORY, expedited: false };
  return d;
}

const toRisk = (d: RiskDecision, decidedBy?: "guardrail"): AnswerRisk => ({
  tier: d.tier,
  ...(d.category ? { category: d.category } : {}),
  decidedBy: decidedBy ?? d.decidedBy,
  expedited: d.expedited,
});

/**
 * R3 and R4 (spec 7.17a): no generated answer. Serves the approved script word for word, the governed task for
 * advocates, and logs a handoff. If the script is missing or fails its hash check, the committed minimal message
 * is served instead (988 and 911 for urgent safety) with an error step, so this path never returns nothing.
 */
async function handoff(run: Run, decision: RiskDecision, decidedBy?: "guardrail"): Promise<AnswerResponse> {
  const { trace } = run;
  const policy = run.policy!;
  run.risk = toRisk(decision, decidedBy);
  const urgent = decision.tier === "R4";
  if (!run.trace.steps.some((s) => s.name === "risk")) {
    const by = decidedBy ? "input screen" : decision.decidedBy === "rule" ? "policy rules" : "classifier";
    trace.note("risk", "ok", TRACE_COPY.riskDecided(decision.tier, decision.category, by));
  }
  const category = decision.category ?? (urgent ? "safety" : UNCLASSIFIED_CATEGORY);
  const map = policy.categoryMap[category] ?? (urgent ? undefined : policy.categoryMap[UNCLASSIFIED_CATEGORY]);

  let snapshot: Snapshot | null = null;
  try {
    snapshot = await snapshotOf(run);
  } catch {
    snapshot = null;
  }
  let scriptUnit = map && snapshot ? variant(snapshot, map.scriptUnitId, run.language, urgent) : undefined;
  let taskUnit = map?.taskUnitId && snapshot && run.config.channel === "advocate" && run.config.includeTask
    ? variant(snapshot, map.taskUnitId, run.language, false)
    : undefined;
  // Final guard, as for answers: a script or task no longer served (on any instance) is not shown. The
  // committed message takes the script's place, so this path still never returns nothing.
  const check = [scriptUnit?.id, taskUnit?.id].filter((id): id is string => !!id);
  if (check.length) {
    let gone: Set<string>;
    try {
      gone = await noLongerServed(run.wsId, check, policy);
    } catch {
      gone = new Set(check);
    }
    if (gone.size) trace.note("guardrail.serving", "error", TRACE_COPY.leftOutNoLongerServed([...gone].join(", ")));
    if (scriptUnit && gone.has(scriptUnit.id)) scriptUnit = undefined;
    if (taskUnit && gone.has(taskUnit.id)) taskUnit = undefined;
  }
  const rendered = renderScript(scriptUnit);
  let lines: string[];
  let script: RenderedScript | null = null;
  if (rendered.ok) {
    script = rendered.script;
    lines = script.lines;
    trace.note("render", "ok", TRACE_COPY.scriptRendered(script.unitId, script.version), { unitIds: [ref(script.unitId, script.version)] });
  } else {
    const id = map?.scriptUnitId ?? category;
    const reason = rendered.reason === "verbatim_hash_mismatch" ? "verbatim_hash_mismatch" : "missing_script";
    trace.note(reason, "error", reason === "verbatim_hash_mismatch" ? TRACE_COPY.hashMismatch(id) : TRACE_COPY.missingScript(id));
    lines = (urgent ? CRISIS_FALLBACK : HANDOFF_FALLBACK)[run.language];
  }

  const task = renderTask(taskUnit);
  const routeTo = map?.routeTo ?? (urgent ? "Crisis warm transfer" : "Supervisor");
  const kb = (scriptUnit?.kb ?? "member_services") as Kb;
  run.kb = kb;
  trace.set({ kb });

  // Handoff record (spec 7.17a): no question text and no personal data.
  const record: Handoff = {
    traceId: trace.traceId,
    channel: run.config.channel,
    tier: decision.tier,
    category,
    routeTo,
    expedited: decision.expedited,
    createdAt: new Date().toISOString(),
  };
  try {
    await getStore().set(ws(run.wsId).handoff(trace.traceId), record);
    trace.note("handoff", "ok", TRACE_COPY.handoffLogged(routeTo));
  } catch {
    trace.note("handoff", "error", TRACE_COPY.handoffFailed);
  }

  const citations: AnswerCitation[] = script
    ? [{ unitId: script.unitId, version: script.version, title: script.title, sourceOfRecord: await sourceOfRecord(run.wsId, scriptUnit!), quote: script.lines[0] }]
    : [];
  const response: AnswerResponse = {
    traceId: trace.traceId,
    kb,
    language: run.language,
    abstained: false,
    answer: lines.join(" "),
    citations,
    scripts: script ? [script] : [],
    task,
    confidence: { retrieval: null, grounding: null },
    stale: false,
    risk: run.risk,
    handoff: {
      routeTo,
      scriptUnitId: script?.unitId ?? map?.scriptUnitId ?? "",
      ...(task ? { taskUnitId: task.unitId } : {}),
    },
  };
  if (script && scriptUnit && scriptUnit.language !== run.language) response.notice = ANSWER_COPY.languageNote[run.language];
  await finish(run, "answered", undefined, script ? [ref(script.unitId, script.version)] : []);
  return response;
}

/**
 * The R2 identity step (spec 7.17a): advocates get the verify identity task first; members and external
 * channels get the approved identity script, or the committed sign in or call line if it cannot be shown.
 */
function identityGate(run: Run, snapshot: Snapshot, policy: ActivePolicy): { task?: RenderedTask; script?: RenderedScript; copy?: string } {
  const map = policy.categoryMap.member_specific;
  if (run.config.channel === "advocate" && map?.taskUnitId) {
    const task = renderTask(variant(snapshot, map.taskUnitId, run.language, false));
    if (task) return { task };
  }
  if (map?.scriptUnitId) {
    const r = renderScript(variant(snapshot, map.scriptUnitId, run.language, false));
    if (r.ok) return { script: r.script };
    run.trace.note(r.reason, "error", r.reason === "verbatim_hash_mismatch" ? TRACE_COPY.hashMismatch(map.scriptUnitId) : TRACE_COPY.missingScriptNoFallback(map.scriptUnitId));
  }
  return { copy: ANSWER_COPY.identity[run.language] };
}

/**
 * Disclaimers that must travel with the answer: every requires_disclaimer target of a cited unit; when no cited
 * unit names one, for R1 the published disclaimer scripts among the candidates or else in the knowledge base and
 * language (the policy's R1 rule; the seed's tier article has no edge of its own), and for R2 those among the
 * candidates, or else those in the knowledge base and language on the topic of a cited unit. For R1 and R2 alike, when no approved disclaimer is available in the knowledge base and language,
 * a disclaimer there that is offline is still required: it cannot render, so the answer is withheld.
 */
function requiredDisclaimers(
  snapshot: Snapshot,
  cited: UnitWithId[],
  candidates: Candidate[],
  decision: RiskDecision,
  kb: Kb,
  language: Lang,
): string[] {
  const citedIds = new Set(cited.map((u) => u.id));
  const ids = new Set(snapshot.edges.filter((e) => e.type === "requires_disclaimer" && citedIds.has(e.from)).map((e) => e.to));
  // R2 carries the R1 duty too (a member specific price question is still regulated information), but only for
  // disclaimers retrieved with the question, so an unrelated R2 answer does not get the whole knowledge base's.
  if ((decision.tier === "R1" || decision.tier === "R2") && ids.size === 0) {
    const isDisclaimer = (u: UnitWithId) => u.published?.body.type === "script" && u.published.body.usage === "disclaimer";
    const fromCandidates = candidates.map((c) => c.unit).filter(isDisclaimer);
    const inScope = (u: UnitWithId) => isDisclaimer(u) && u.kb === kb && u.language === language;
    // R2 without a retrieved disclaimer still gets the in scope disclaimers on the topic of what it cites (for example
    // a price answer citing the tier article gets the pricing disclaimer), so the duty never depends on whether the
    // linked price task happened to rank (decision log 2026-12-01). An unrelated R2 answer gets none.
    const citedTopics = new Set(cited.map((u) => `${u.domain}|${u.topic}`));
    const onCitedTopic = (u: UnitWithId) => citedTopics.has(`${u.domain}|${u.topic}`);
    let pool = fromCandidates.length
      ? fromCandidates
      : decision.tier === "R2"
        ? snapshot.units.filter((u) => inScope(u) && onCitedTopic(u))
        : snapshot.units.filter(inScope);
    // A disclaimer taken offline is still required: with no other approved disclaimer the answer is withheld
    // (it cannot render), never served without one. R2 carries the same duty (decision log), so an R2 answer in
    // that knowledge base and language is withheld too while its disclaimer is offline.
    if (pool.length === 0 && !snapshot.units.some(inScope)) pool = (snapshot.offline ?? []).filter(inScope);
    for (const u of pool) ids.add(u.id);
  }
  return [...ids];
}

/** A unit by id, or its published variant in `language`. `strict` refuses a variant in another language. */
function variant(snapshot: Snapshot, id: string, language: Lang, strict: boolean): UnitWithId | undefined {
  const base = snapshotUnit(snapshot, id);
  const group = base?.variantGroupId;
  const inLanguage = base?.language === language ? base : snapshot.units.find((u) => u.variantGroupId === group && u.language === language);
  if (inLanguage) return inLanguage;
  return strict ? undefined : base;
}

/**
 * The pieces among `ids` that are no longer served, read in one call: missing, not retrievable, offline,
 * retired or without a published copy. Throws when the read fails, so callers fail closed.
 */
async function noLongerServed(wsId: string, ids: string[], policy: ActivePolicy): Promise<Set<string> & { byReview?: Set<string> }> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Set();
  const docs = await getStore().getAll<Unit>(unique.map((id) => ws(wsId).unit(id)));
  // The review and expiry rules, read fresh: the same predicate retrieval used, so a grace period that ended
  // (or a rule saved on another instance) after the snapshot was cached still stops the piece here.
  const byReview = await reviewOfflineIds(wsId, docs.map((d, i) => (d ? { ...d, id: unique[i] } : null)), policy.categoryMap);
  const gone: Set<string> & { byReview?: Set<string> } = new Set(unique.filter((id, i) => {
    const u = docs[i];
    return !u || !u.retrievable || !!u.offline || u.status === "retired" || !u.published || byReview.has(id);
  }));
  gone.byReview = new Set([...byReview.keys()].filter((id) => gone.has(id)));
  return gone;
}

const snapshotUnit = (snapshot: Snapshot, id: string) => snapshot.units.find((u) => u.id === id);

/** The snapshot as answers may use it now: pieces the review and expiry rules stopped serving count as offline. */
async function snapshotOf(run: Run): Promise<Snapshot> {
  if (run.snapshot) return run.snapshot;
  const [raw, policy] = await Promise.all([loadSnapshot(run.wsId), run.policy ?? getActivePolicy(run.wsId)]);
  return (run.snapshot ??= applyReviewRules(raw, policy.categoryMap).snapshot);
}

/** The source of record reference of a unit's first source, or null. */
async function sourceOfRecord(wsId: string, unit: UnitWithId): Promise<string | null> {
  const sourceId = unit.sourceRefs[0]?.sourceId;
  if (!sourceId) return null;
  try {
    const source = await getStore().get<Source>(ws(wsId).source(sourceId));
    return source?.sourceOfRecord.reference ?? null;
  } catch {
    return null;
  }
}

/** The model's quote when it really appears in the unit's published text (ignoring case and spacing), else empty. */
function verifiedQuote(quote: string, unit: UnitWithId): string {
  const squash = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
  const q = squash(quote);
  if (!q) return "";
  return squash(`${unit.published!.title}\n${publishedText(unit.published!)}`).includes(q) ? quote.trim() : "";
}

const CITATION_TYPE_ORDER: Record<string, number> = { article: 0, task: 1, script: 2 };

/**
 * Orders citations so the first one is the primary source, the same on every channel for the same retrieval
 * (spec 7.12: both channels cite the same unit): articles before guided tasks before scripts, then by retrieval
 * rank, which does not depend on the channel. The model's own order is not used.
 */
export function orderCitations<T extends { unit: { id: string; type: string } }>(cited: T[], candidates: { unit: { id: string } }[]): T[] {
  const rank = (id: string) => {
    const i = candidates.findIndex((c) => c.unit.id === id);
    return i < 0 ? Number.MAX_SAFE_INTEGER : i;
  };
  return [...cited].sort(
    (a, b) => (CITATION_TYPE_ORDER[a.unit.type] ?? 9) - (CITATION_TYPE_ORDER[b.unit.type] ?? 9) || rank(a.unit.id) - rank(b.unit.id),
  );
}

function uniqueBy<T>(items: T[], key: (t: T) => string): T[] {
  const seen = new Set<string>();
  return items.filter((t) => (seen.has(key(t)) ? false : (seen.add(key(t)), true)));
}

/** An abstention with channel copy and empty citations (spec 7.14). */
async function abstain(
  run: Run,
  reason: AbstainReason,
  extra: { retrieval?: number; grounding?: number; decision?: RiskDecision; error?: AnswerResponse["error"] } = {},
): Promise<AnswerResponse> {
  const response: AnswerResponse = {
    traceId: run.trace.traceId,
    kb: run.kb,
    language: run.language,
    abstained: true,
    abstainReason: reason,
    answer: abstainMessage(reason, run.config.channel, run.language),
    citations: [],
    scripts: [],
    task: null,
    confidence: { retrieval: extra.retrieval ?? null, grounding: extra.grounding ?? null },
    stale: false,
    risk: run.risk,
    handoff: null,
  };
  if (extra.error) response.error = extra.error;
  // R2 keeps its identity step even when no general answer is found.
  if (extra.decision?.tier === "R2" && run.policy && reason !== "ai_cap" && reason !== "error") {
    try {
      const gate = identityGate(run, await snapshotOf(run), run.policy);
      if (gate.task) response.task = gate.task;
      if (gate.script) {
        response.scripts = [gate.script];
        // The approved identity script offers help, so it replaces the "couldn't find an approved answer" copy
        // instead of following it (QA: the two sentences contradicted each other). Members see only the script;
        // an external caller gets its text as the answer.
        // Only when no general answer was found; any other decline keeps its own copy.
        const noGeneralAnswer = reason === "no_match" || reason === "insufficient_support";
        if (noGeneralAnswer && run.config.channel === "member") response.answer = "";
        else if (noGeneralAnswer && run.config.channel === "external") response.answer = gate.script.lines.join(" ");
      }
      if (gate.copy) response.answer = `${response.answer}\n\n${gate.copy}`;
    } catch {
      response.answer = `${response.answer}\n\n${ANSWER_COPY.identity[run.language]}`;
    }
  }
  // A clinical question the classifier missed but the model refused: show the approved pharmacist handoff.
  if (reason === "medical_advice" && run.policy) {
    const map = run.policy.categoryMap.clinical_advice;
    try {
      const r = map ? renderScript(variant(await snapshotOf(run), map.scriptUnitId, run.language, false)) : null;
      if (r?.ok) response.scripts = [r.script];
    } catch {
      // The abstention copy already tells the member what to do.
    }
  }
  await noteGap(run, reason);
  await offerTopics(run, reason, response);
  await finish(run, "abstained", reason, response.scripts.map((s) => ref(s.unitId, s.version)));
  return response;
}

/** Topic lookups never hold a decline back longer than this. */
const SUGGESTIONS_TIMEOUT_MS = 3000;

/**
 * After a decline for lack of an approved answer, on the app's own channels, adds up to four topics with approved
 * answers (lib/answer/suggestions.ts). Never for R2 to R4, a blocked question, the daily cap or a failure. In the
 * member chat a second decline in a row gets the shorter repeat line. Best effort: if the topics cannot be
 * read in time the decline is unchanged, and nothing here can turn a decline into an answer.
 */
async function offerTopics(run: Run, reason: AbstainReason, response: AnswerResponse): Promise<void> {
  if (!run.offerSuggestions || !SUGGESTION_REASONS.has(reason) || !run.policy) return;
  if (run.risk && tierRank(run.risk.tier) >= tierRank("R2")) return;
  const channel = run.config.channel === "member" ? "member" : "advocate";
  let suggestions: Suggestion[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const policy = run.policy;
    const work = Promise.all([snapshotOf(run), getStore().list<Intent>(ws(run.wsId).intents())]).then(([snapshot, intents]) =>
      buildSuggestions({ intents, units: snapshot.units, language: run.language, channel, policy, preferKb: run.kb }),
    );
    work.catch(() => undefined);
    suggestions = await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Topic suggestions timed out.")), SUGGESTIONS_TIMEOUT_MS);
      }),
    ]);
  } catch (e) {
    console.error("Topic suggestions failed", run.trace.traceId, e instanceof Error ? e.name : "error");
  } finally {
    clearTimeout(timer);
  }
  if (suggestions.length) {
    response.suggestions = suggestions;
    run.trace.note("suggestions", "ok", TRACE_COPY.suggestionsOffered(suggestions.length));
  }
  if (channel === "member" && run.followsDecline) {
    response.answer = repeatAbstainMessage(run.language, suggestions.length > 0);
    response.repeat = true;
  }
}

/**
 * Saves an R0 or R1 question declined for lack of an approved answer to the gaps queue (spec 7.17a): only the
 * scrubbed question, with the embedding retrieval already made. Best effort and bounded in time: a failure or a
 * slow store is traced and never changes the answer.
 */
async function noteGap(run: Run, reason: AbstainReason): Promise<void> {
  if (!run.gap || !run.kb || !isGapOutcome(run.risk?.tier, reason)) return;
  // The shared showcase is read only: visitors' questions are never written into it.
  if (run.wsId === SHOWCASE_ID) {
    run.trace.note("gap", "ok", GAP_TRACE.skippedShowcase);
    return;
  }
  // Any failed step (a model or search outage, a withheld disclaimer) means the decline may not be about missing
  // knowledge, so it is not recorded.
  if (run.failed || run.trace.steps.some((s) => s.status === "error")) {
    run.trace.note("gap", "ok", GAP_TRACE.skippedFailure);
    return;
  }
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const work = recordGap(run.wsId, {
    questionScrubbed: run.gap.question,
    kb: run.kb,
    traceId: run.trace.traceId,
    language: run.language,
    embedding: run.gap.embedding,
  });
  try {
    await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          reject(new Error("Gap record timed out."));
        }, GAP_RECORD_TIMEOUT_MS);
      }),
    ]);
    run.trace.add({ name: "gap", startedAt, ms: Date.now() - t0, status: "ok", detail: GAP_TRACE.recorded });
  } catch (e) {
    work.catch(() => undefined);
    console.error("Gap record failed", run.trace.traceId, e instanceof Error ? e.name : "error");
    // A write that timed out keeps running and may still land, so the trace says so rather than "not saved".
    run.trace.add({ name: "gap", startedAt, ms: Date.now() - t0, status: "error", detail: timedOut ? GAP_TRACE.slow : GAP_TRACE.failed });
  } finally {
    clearTimeout(timer);
  }
}

async function finish(run: Run, decision: Trace["decision"], reason: string | undefined, units: string[]): Promise<void> {
  await run.trace.finish(decision, reason, {
    versions: run.versions,
    ...(run.model ? { model: run.model } : {}),
    ...(run.risk ? { risk: run.risk } : {}),
    units,
    scores: run.scores,
  });
}
