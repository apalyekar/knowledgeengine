import { randomUUID } from "node:crypto";
import type { z } from "zod";
import { getAi, shouldUseFakes } from "@/lib/ai/ai";
import { HttpError } from "@/lib/auth/guard";
import { runChecks } from "@/lib/checks";
import { unitText } from "@/lib/checks/text";
import { GAP_COPY } from "@/lib/copy/gaps";
import { ws } from "@/lib/db/paths";
import { getStore, type TxStore } from "@/lib/db/store";
import {
  EMBEDDING_DIMENSIONS,
  type Gap,
  type Kb,
  type Review,
  type RiskTier as RiskTierSchema,
  type Source,
  type SourceRef as SourceRefSchema,
  type SourceVersion,
  type Unit,
  type UnitBody,
  type UnitVersion,
} from "@/lib/domain/schemas";
import { AUDIT_ACTIONS, audit } from "@/lib/governance/audit";
import { reviewId } from "@/lib/governance/reviews";
import { assertPersona, contentHashOf, ensureCan, governedTransaction, nowIso, type Actor, type UnitWithId } from "@/lib/governance/common";
import { PAGE_SIZE, paginate, type Page } from "@/lib/paging";
import { TranslationIncompleteError, translateUnit } from "@/lib/pipeline/translate";
import { toPromptUnit, type PromptUnit } from "@/lib/prompts/core";
import { GAP_DRAFT_PROMPT_VERSION, GAP_DRAFT_SYSTEM, gapDraftSchema, gapDraftUser, type GapDraftOutput, type SourceExcerpt } from "@/lib/prompts/gapDraft";
import { retrieve } from "@/lib/retrieval/retrieve";
import { defaultReviewBy, normalizeReviewSettings } from "@/lib/settings/reviewRules";
import { MAX_UNIT_TITLE_CHARS } from "@/lib/studio/limits";
import { AiCapError } from "@/lib/workspace/usage";

/** Two declined questions are one gap when their embeddings have a cosine of at least this (spec 7.17a). */
export const GAP_MIN_COSINE = 0.9;
/** Only general and regulated questions become gaps. R2 to R4 never do (acceptance 22g). */
export const GAP_TIERS: readonly RiskTier[] = ["R0", "R1"];
/**
 * Declines that mean "no approved answer exists": nothing matched, or what matched did not support an answer.
 * Out of scope, medical advice, blocked input, the daily cap and errors are not knowledge gaps.
 */
export const GAP_REASONS: readonly string[] = ["no_match", "insufficient_support"];
/** The newest trace ids kept on a gap; the count keeps going up past it. */
export const MAX_GAP_TRACES = 50;
const MAX_QUESTION_CHARS = 1000;
/** A draft that has not finished in this time is treated as abandoned and may be started again. */
const DRAFT_LEASE_MS = 3 * 60_000;
const MAX_DRAFT_UNITS = 6;
const MAX_SOURCE_CHARS = 20_000;
const MAX_REASON_CHARS = 300;
const GAP_ID = /^gap_[a-f0-9]{20}$/;

export type GapWithId = Gap & { id: string };
type RiskTier = z.infer<typeof RiskTierSchema>;
type SourceRef = z.infer<typeof SourceRefSchema>;

/** Whether an answer outcome is recorded as a gap. */
export function isGapOutcome(tier: RiskTier | undefined | null, reason: string): boolean {
  return !!tier && GAP_TIERS.includes(tier) && GAP_REASONS.includes(reason);
}

export const isGapId = (id: string) => GAP_ID.test(id);
const newGapId = () => `gap_${randomUUID().replace(/-/g, "").slice(0, 20)}`;

/** Store transactions can lose a race; retry a few times, as Firestore does. */
async function transact<R>(fn: (tx: TxStore) => Promise<R>): Promise<R> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await getStore().runTransaction(fn);
    } catch (e) {
      if (e instanceof HttpError || attempt >= 3 || !/conflict|aborted|contention/i.test(String(e))) throw e;
    }
  }
}

/**
 * Records a declined R0 or R1 question (spec 7.17a). `questionScrubbed` must already be de identified; it is the
 * only question text stored. A question whose embedding has a cosine of at least GAP_MIN_COSINE with an existing
 * gap in the same knowledge base and language joins it (count, last seen and trace ids); otherwise a new gap
 * starts. Pass the embedding the retrieval step already computed to avoid embedding the question again. A
 * repeat for the same trace is ignored.
 */
export async function recordGap(
  wsId: string,
  input: { questionScrubbed: string; kb: Kb; traceId: string; language?: "en" | "es"; embedding?: number[] },
): Promise<void> {
  const question = input.questionScrubbed.trim().slice(0, MAX_QUESTION_CHARS);
  if (!question || !input.traceId) return;
  const language = input.language ?? "en";
  const embedding =
    input.embedding?.length === EMBEDDING_DIMENSIONS ? input.embedding : (await getAi().embed([question], wsId))[0];
  const p = ws(wsId);
  const [nearest] = await getStore().findNearest<Gap>(
    p.gaps(),
    "embedding",
    embedding,
    [
      ["kb", "==", input.kb],
      ["language", "==", language],
    ],
    1,
  );
  const at = nowIso();
  if (nearest && 1 - nearest.distance >= GAP_MIN_COSINE) {
    const joined = await transact(async (tx) => {
      const cur = await tx.get<Gap>(p.gap(nearest.doc.id));
      if (!cur) return false;
      if (cur.traceIds.includes(input.traceId)) return true;
      tx.update(p.gap(nearest.doc.id), {
        count: cur.count + 1,
        lastSeen: at,
        traceIds: [...cur.traceIds, input.traceId].slice(-MAX_GAP_TRACES),
      });
      return true;
    });
    if (joined) return;
  }
  const gap: Gap = {
    questionScrubbed: question,
    kb: input.kb,
    language,
    count: 1,
    firstSeen: at,
    lastSeen: at,
    traceIds: [input.traceId],
    embedding,
  };
  await getStore().set(p.gap(newGapId()), gap);
}

type Reader = { get<T>(path: string): Promise<T | null> };
const STAGES = ["peer", "legal", "clinical"] as const;

/**
 * A draft that will not go further: retired, or rejected at any review stage of its current version (a rejection
 * returns the unit to draft with the rejected review on that version). Such a draft no longer blocks a new one.
 */
async function isClosedDraft(reader: Reader, wsId: string, unitId: string, unit: Unit): Promise<boolean> {
  if (unit.status === "retired") return true;
  const reviews = await Promise.all(STAGES.map((s) => reader.get<Review>(ws(wsId).review(reviewId(unitId, unit.version, s)))));
  return reviews.some((r) => r?.decision === "rejected");
}

/** What the gaps screen shows for a draft. */
export type GapDraftView = Pick<UnitWithId, "id" | "title" | "status" | "servingState" | "published" | "version">;
export type GapView = Omit<GapWithId, "embedding" | "drafting"> & {
  draft: GapDraftView | null;
  /** The linked draft was retired or rejected, so a new draft may be made. */
  draftClosed: boolean;
};

const toView = (g: GapWithId, unit: UnitWithId | null, closed: Set<string>): GapView => {
  const { embedding, drafting, ...rest } = g;
  void embedding;
  void drafting;
  return {
    ...rest,
    draftClosed: !!unit && closed.has(unit.id),
    draft: unit ? { id: unit.id, title: unit.title, status: unit.status, servingState: unit.servingState, published: unit.published, version: unit.version } : null,
  };
};

async function draftUnits(wsId: string, gaps: GapWithId[]): Promise<{ units: Map<string, UnitWithId>; closed: Set<string> }> {
  const ids = [...new Set(gaps.flatMap((g) => (g.draftUnitId ? [g.draftUnitId] : [])))];
  const found = await Promise.all(ids.map((id) => getStore().get<Unit>(ws(wsId).unit(id))));
  const units = new Map(ids.flatMap((id, i) => (found[i] ? [[id, { ...found[i]!, id }] as const] : [])));
  const flags = await Promise.all([...units.values()].map((u) => isClosedDraft(getStore(), wsId, u.id, u)));
  const closed = new Set([...units.keys()].filter((_, i) => flags[i]));
  return { units, closed };
}

/** Gaps for the screen, most recently asked first, optionally in one knowledge base, with each draft's status. */
export async function listGaps(wsId: string, filter: { kb?: Kb } = {}): Promise<GapView[]> {
  const all = await getStore().list<Gap>(ws(wsId).gaps());
  const gaps = all.filter((g) => !filter.kb || g.kb === filter.kb).sort((a, b) => b.lastSeen.localeCompare(a.lastSeen) || a.id.localeCompare(b.id));
  const { units, closed } = await draftUnits(wsId, gaps);
  return gaps.map((g) => toView(g, g.draftUnitId ? (units.get(g.draftUnitId) ?? null) : null, closed));
}

/** Every gap field the list uses: all but the question's embedding and the drafting lease. */
export const GAP_LIST_FIELDS = ["questionScrubbed", "kb", "language", "count", "firstSeen", "lastSeen", "traceIds", "draftUnitId", "draftKind"] as const;

/**
 * One page of the gaps screen: the same filter and order as listGaps, applied to every gap before paging. Reads
 * the listed fields only (no embeddings), and looks up drafts only for the page's rows. Ordering stays in memory
 * so a knowledge base filter needs no composite index.
 */
export async function loadGapPage(wsId: string, filter: { kb?: Kb }, page: number, size: number = PAGE_SIZE): Promise<Page<GapView>> {
  const all = await getStore().list<Gap>(ws(wsId).gaps(), [], undefined, undefined, { select: GAP_LIST_FIELDS });
  const gaps = all.filter((g) => !filter.kb || g.kb === filter.kb).sort((a, b) => b.lastSeen.localeCompare(a.lastSeen) || a.id.localeCompare(b.id));
  const paged = paginate(gaps, page, size);
  const { units, closed } = await draftUnits(wsId, paged.items);
  return { ...paged, items: paged.items.map((g) => toView(g, g.draftUnitId ? (units.get(g.draftUnitId) ?? null) : null, closed)) };
}

export async function getGap(wsId: string, gapId: string): Promise<GapView | null> {
  if (!isGapId(gapId)) return null;
  const gap = await getStore().get<Gap>(ws(wsId).gap(gapId));
  if (!gap) return null;
  const g = { ...gap, id: gapId };
  const { units, closed } = await draftUnits(wsId, [g]);
  return toView(g, g.draftUnitId ? (units.get(g.draftUnitId) ?? null) : null, closed);
}

export type DraftFromGapResult = { unit: UnitWithId; created: boolean; kind: "answer" | "note" };

/**
 * "Draft an answer" (spec 7.17a, acceptance 22g). Drafts one article or task from the closest approved units and
 * their source sections, all fenced as data, and saves it as a normal draft (`origin: ai_extracted`) linked to
 * the gap. When nothing approved supports an answer, or the draft names a figure the sources do not contain, a
 * plain note is saved instead of invented content; it has no source, so it cannot pass checks until a person adds
 * one. Checks run on the new draft, which then follows the usual approval path. AI never submits or publishes.
 * Idempotent: a gap that already has a draft returns it, unless that draft was retired or rejected, when a new
 * draft (with new ids) replaces the link. The old draft keeps its history.
 */
export async function draftFromGap(wsId: string, actor: Actor, gapId: string): Promise<DraftFromGapResult> {
  assertPersona(actor);
  await ensureCan(wsId, actor, "draftGap", { type: "gap", id: gapId });
  if (!isGapId(gapId)) throw new HttpError(404, GAP_COPY.notFound);
  const p = ws(wsId);
  const token = randomUUID();

  const claim = await transact(async (tx) => {
    const gap = await tx.get<Gap>(p.gap(gapId));
    if (!gap) throw new HttpError(404, GAP_COPY.notFound);
    if (gap.draftUnitId) {
      const unit = await tx.get<Unit>(p.unit(gap.draftUnitId));
      if (unit && !(await isClosedDraft(tx, wsId, gap.draftUnitId, unit))) return { gap, existing: { ...unit, id: gap.draftUnitId } };
    }
    if (gap.drafting && Date.now() - Date.parse(gap.drafting.at) < DRAFT_LEASE_MS) throw new HttpError(409, GAP_COPY.busy);
    tx.update(p.gap(gapId), { drafting: { token, at: nowIso() } });
    return { gap, existing: null };
  });
  if (claim.existing) {
    return { unit: claim.existing, created: false, kind: claim.gap.draftKind ?? (claim.existing.sourceRefs.length ? "answer" : "note") };
  }

  // A rejected earlier draft that was never published is retired with its language variants when the new
  // draft is saved, so one question never has two open drafts and the old one cannot be resubmitted. A retired
  // one needs nothing; a published one keeps serving and is left to the usual review.
  const previous = claim.gap.draftUnitId ? await getStore().get<Unit>(p.unit(claim.gap.draftUnitId)) : null;
  const replaceGroup = previous && previous.status !== "retired" && previous.published === null ? previous.variantGroupId : null;
  const replaceIds = replaceGroup
    ? (await getStore().list<Unit>(p.units(), [["variantGroupId", "==", replaceGroup]])).map((u) => u.id)
    : [];
  const replaced: { id: string; status: Unit["status"] }[] = [];

  let built: Built;
  try {
    // The first draft keeps the plain ids; a redraft after a rejected or retired one gets fresh ids.
    const idBase = claim.gap.draftUnitId ? `${gapId}_${Date.now().toString(36)}` : gapId;
    built = await buildDraft(wsId, actor, idBase, claim.gap);
    await governedTransaction(wsId, actor, { type: "gap", id: gapId }, async (tx) => {
      replaced.length = 0;
      const gap = await tx.get<Gap>(p.gap(gapId));
      if (!gap) throw new HttpError(404, GAP_COPY.notFound);
      if (gap.drafting?.token !== token) throw new HttpError(409, GAP_COPY.busy);
      const olds = await Promise.all(replaceIds.map(async (id) => ({ id, unit: await tx.get<Unit>(p.unit(id)) })));
      const at = nowIso();
      for (const { id, unit: old } of olds) {
        if (!old || old.status === "retired" || old.published !== null) continue;
        tx.update(p.unit(id), { status: "retired", retrievable: false, updatedAt: at });
        replaced.push({ id, status: old.status });
      }
      for (const { id, ...unit } of built.units) {
        tx.set(p.unit(id), unit);
        // The person who asked for the draft is its author of record, so they cannot also approve it.
        const version: UnitVersion = {
          version: unit.version,
          type: unit.type,
          title: unit.title,
          summary: unit.summary,
          body: unit.body,
          contentHash: unit.contentHash,
          status: unit.status,
          changeSummary: GAP_COPY.changeSummary,
          createdAt: unit.createdAt,
          createdBy: actor.personaId,
          origin: unit.origin,
        };
        tx.set(p.unitVersion(id, unit.version), version);
      }
      tx.update(p.gap(gapId), { draftUnitId: built.units[0].id, draftKind: built.kind, drafting: null });
    });
  } catch (e) {
    await releaseLease(wsId, gapId, token);
    throw e;
  }

  // Checks run on every new draft (acceptance 22g). A check that cannot run leaves the draft in place; the editor
  // runs them again before it can be submitted.
  for (const u of built.units) {
    try {
      await runChecks(wsId, u);
    } catch (e) {
      if (e instanceof AiCapError) break;
      console.error("Gap draft checks failed", u.id, e instanceof Error ? e.name : "error");
    }
  }
  const unit = built.units[0];
  for (const r of replaced) {
    await audit(wsId, {
      actorId: actor.personaId,
      actorRole: actor.role,
      action: AUDIT_ACTIONS.gap_draft_replaced,
      targetType: "unit",
      targetId: r.id,
      before: { status: r.status },
      after: { status: "retired", gapId, replacedBy: unit.id, reason: GAP_COPY.replacedReason },
    });
  }
  await audit(wsId, {
    actorId: actor.personaId,
    actorRole: actor.role,
    action: AUDIT_ACTIONS.gap_drafted,
    targetType: "unit",
    targetId: unit.id,
    before: null,
    after: { gapId, kind: built.kind, status: unit.status, version: unit.version, prompt: GAP_DRAFT_PROMPT_VERSION },
  });
  return { unit, created: true, kind: built.kind };
}

async function releaseLease(wsId: string, gapId: string, token: string): Promise<void> {
  try {
    await transact(async (tx) => {
      const gap = await tx.get<Gap>(ws(wsId).gap(gapId));
      if (gap?.drafting?.token === token) tx.update(ws(wsId).gap(gapId), { drafting: null });
    });
  } catch {
    // The lease expires on its own.
  }
}

type Built = { units: UnitWithId[]; kind: "answer" | "note" };

/** Every number in the text (prices, days, phone numbers), with thousands separators removed. */
const figures = (s: string) => (s.match(/\d+(?:[.,]\d+)*/g) ?? []).map((n) => n.replace(/,/g, "").replace(/\.0+$/, ""));

/** Numbers in the draft that do not appear anywhere in the approved material. */
export function unsupportedFigures(draftText: string, material: string): string[] {
  const known = new Set(figures(material));
  return [...new Set(figures(draftText))].filter((n) => !known.has(n));
}

function sameRef(a: SourceRef, b: SourceRef): boolean {
  return a.sourceId === b.sourceId && a.sourceVersion === b.sourceVersion && a.sectionId === b.sectionId;
}

/** Source sections behind the units, from sources that are not retired, within a size budget. */
async function sourceMaterial(wsId: string, units: UnitWithId[]): Promise<{ excerpts: SourceExcerpt[]; usable: Set<string> }> {
  const store = getStore();
  const refs: SourceRef[] = [];
  for (const u of units) for (const r of u.sourceRefs) if (!refs.some((x) => sameRef(x, r))) refs.push(r);
  const sourceIds = [...new Set(refs.map((r) => r.sourceId))];
  const sources = new Map(
    (await Promise.all(sourceIds.map(async (id) => [id, await store.get<Source>(ws(wsId).source(id))] as const))).filter(
      (e): e is readonly [string, Source] => !!e[1] && e[1].status !== "retired",
    ),
  );
  const versionKeys = [...new Set(refs.filter((r) => sources.has(r.sourceId)).map((r) => `${r.sourceId}@${r.sourceVersion}`))];
  const versions = new Map(
    await Promise.all(
      versionKeys.map(async (key) => {
        const [id, n] = key.split("@");
        return [key, await store.get<SourceVersion>(ws(wsId).sourceVersion(id, Number(n)))] as const;
      }),
    ),
  );
  const excerpts: SourceExcerpt[] = [];
  let budget = MAX_SOURCE_CHARS;
  for (const r of refs) {
    const source = sources.get(r.sourceId);
    const section = versions.get(`${r.sourceId}@${r.sourceVersion}`)?.sections.find((s) => s.id === r.sectionId);
    if (!source || !section || budget <= 0) continue;
    const text = section.text.slice(0, budget);
    budget -= text.length;
    excerpts.push({ sourceTitle: source.title, heading: section.heading, text });
  }
  return { excerpts, usable: new Set(sources.keys()) };
}

function toBody(d: GapDraftOutput["draft"]): UnitBody {
  if (d.type === "article") return { type: "article", sections: d.sections.filter((s) => s.text.trim() !== "") };
  return { type: "task", trigger: d.trigger, inputs: d.inputs, steps: d.steps };
}

const hasContent = (b: UnitBody) => (b.type === "article" ? b.sections.length > 0 : b.type === "task" ? b.steps.length > 0 : b.lines.length > 0);
const clampTitle = (t: string) => {
  const s = t.replace(/\s+/g, " ").trim();
  return s.length <= MAX_UNIT_TITLE_CHARS ? s : `${s.slice(0, MAX_UNIT_TITLE_CHARS - 3).trimEnd()}...`;
};
const embeddingModel = () => (shouldUseFakes() ? "fake-embedding" : process.env.EMBED_MODEL || "gemini-embedding-001");

/** Retrieves the closest approved units, asks the model for a draft and builds the units to save. Saves nothing. */
async function buildDraft(wsId: string, actor: Actor, idBase: string, gap: Gap): Promise<Built> {
  const question = gap.questionScrubbed;
  const now = new Date();
  const at = now.toISOString();
  const reviewRules = normalizeReviewSettings(await getStore().get<unknown>(ws(wsId).reviewSettings()));
  const base = {
    kb: gap.kb,
    variantGroupId: `vg_${idBase}`,
    ownerId: actor.personaId,
    version: 1,
    status: "draft" as const,
    published: null,
    retrievable: false,
    servingState: null,
    sourceChange: null,
    // Drafts get the workspace's default review period for their type (Platform, Settings); see `make` and `note`.
    reviewBy: defaultReviewBy("article", reviewRules, now),
    expiresAt: null,
    canonicalOf: null,
    embeddingModel: embeddingModel(),
    createdAt: at,
    updatedAt: at,
  };
  const enId = `u_${idBase}_en`;

  // Drafts are written in English, the language of the source documents; the Spanish variant follows as a
  // translation, as for uploaded documents. Search by meaning matches a Spanish question to English units.
  const retrieval = await retrieve(wsId, { text: question, kb: gap.kb, language: "en" });
  const candidates = retrieval.candidates
    .map((c) => c.unit)
    .filter((u) => u.published && u.retrievable && u.status !== "retired" && u.published.body.type !== "script")
    .slice(0, MAX_DRAFT_UNITS);

  const note = (why: string, lead?: UnitWithId): Built => {
    const content = {
      title: clampTitle(question),
      summary: GAP_COPY.noteSummary,
      body: {
        type: "article" as const,
        sections: [
          { heading: GAP_COPY.noteQuestionHeading, text: question },
          { heading: GAP_COPY.noteNeededHeading, text: GAP_COPY.noteNeeded },
          { heading: GAP_COPY.noteWhyHeading, text: why },
        ],
      },
    };
    const unit: UnitWithId = {
      ...base,
      id: enId,
      type: "article",
      language: "en",
      ...content,
      regulatedClass: "none",
      intentIds: [],
      domain: lead?.domain ?? "",
      topic: lead?.topic ?? "",
      subtopic: lead?.subtopic ?? "",
      contentHash: contentHashOf(content),
      draftEmbedding: null,
      sourceRefs: [],
      translationOf: null,
      origin: "ai_extracted",
      aiRationale: GAP_COPY.noteRationale,
      aiConfidence: 0,
    };
    return { units: [unit], kind: "note" };
  };

  if (candidates.length === 0) return note(GAP_COPY.noteNoCandidates);

  const promptUnits = candidates.map((u) => toPromptUnit(u)).filter((u): u is PromptUnit => !!u);
  const { excerpts, usable } = await sourceMaterial(wsId, candidates);
  const { data } = await getAi().generate({
    system: GAP_DRAFT_SYSTEM,
    user: gapDraftUser({ kb: gap.kb, question, units: promptUnits, sources: excerpts }),
    schema: gapDraftSchema(candidates.map((u) => u.id)),
    temperature: 0,
    wsId,
  });
  const lead = candidates[0];
  if (!data.supported) {
    const reason = data.reason.replace(/\s+/g, " ").trim().slice(0, MAX_REASON_CHARS);
    return note(reason || GAP_COPY.noteNoCandidates, lead);
  }

  const used = candidates.filter((u) => data.usedUnitIds.includes(u.id));
  const refs: SourceRef[] = [];
  for (const u of used) for (const r of u.sourceRefs) if (usable.has(r.sourceId) && !refs.some((x) => sameRef(x, r))) refs.push(r);
  if (used.length === 0 || refs.length === 0) return note(GAP_COPY.noteNoRefs, lead);

  const body = toBody(data.draft);
  const content = { title: clampTitle(data.title), summary: data.summary.trim(), body };
  if (!content.title || !hasContent(body)) return note(GAP_COPY.noteNoRefs, lead);
  // Prices and other figures may only come from the approved material.
  const material = [...promptUnits.map((u) => `${u.published.title}\n${unitText(u.published)}`), ...excerpts.map((e) => `${e.heading}\n${e.text}`)].join("\n");
  if (unsupportedFigures(unitText(content), material).length) return note(GAP_COPY.noteFigures, lead);

  const primary = used[0];
  const regulatedClass =
    data.regulatedClass !== "none" ? data.regulatedClass : (used.find((u) => u.regulatedClass !== "none")?.regulatedClass ?? "none");
  const intentIds = [...new Set(used.flatMap((u) => u.intentIds))];
  const rationale = GAP_COPY.draftRationale(data.rationale.replace(/\s+/g, " ").trim());

  // The Spanish variant is best effort, as for uploaded documents: an incomplete or failed translation leaves
  // the English draft on its own (the parity check then reports it). The daily cap stops the whole draft.
  const translated = await translateUnit(content, wsId).catch((e: unknown) => {
    if (e instanceof AiCapError) throw e;
    if (!(e instanceof TranslationIncompleteError)) console.error("Gap draft translation failed", e instanceof Error ? e.name : "error");
    return null;
  });
  // The translation must not add or change a figure either; one that does is dropped and the English stays.
  const es = translated && unsupportedFigures(unitText(translated), material).length === 0 ? translated : null;
  const embedText = (c: { title: string; summary: string; body: UnitBody }) => unitText(c);
  const vectors = await getAi().embed(es ? [embedText(content), embedText(es)] : [embedText(content)], wsId);

  const make = (language: "en" | "es", c: { title: string; summary: string; body: UnitBody }, vector: number[]): UnitWithId => ({
    ...base,
    id: language === "en" ? enId : `u_${idBase}_es`,
    type: body.type,
    reviewBy: defaultReviewBy(body.type, reviewRules, now),
    language,
    title: c.title,
    summary: c.summary,
    body: c.body,
    regulatedClass,
    intentIds,
    domain: primary.domain,
    topic: primary.topic,
    subtopic: primary.subtopic,
    contentHash: contentHashOf(c),
    draftEmbedding: vector,
    sourceRefs: refs,
    translationOf: language === "es" ? enId : null,
    origin: language === "en" ? "ai_extracted" : "ai_translated",
    aiRationale: rationale,
    aiConfidence: data.confidence,
  });
  const units = [make("en", content, vectors[0])];
  if (es) units.push(make("es", es, vectors[1]));
  return { units, kind: "answer" };
}
