import { getAi } from "@/lib/ai/ai";
import type { Kb, TraceStep, Unit } from "@/lib/domain/schemas";
import { AiCapError } from "@/lib/workspace/usage";
import { getThresholds } from "@/lib/settings/thresholds";
import { bm25 } from "./bm25";
import { TRACE_COPY } from "@/lib/copy/answer";
import { markExpiredStale } from "@/lib/drift/expiry";
import { groupAutoOffline, reviewExemption } from "@/lib/drift/serving";
import { getActivePolicy } from "@/lib/risk/policy";
import { DEFAULT_REVIEW_SETTINGS } from "@/lib/settings/reviewRules";
import { loadSnapshot, type UnitWithId } from "./cache";
import { applyReviewRules } from "./reviewServing";
import { expandGraph } from "./graph";
import { RERANK_KEEP, rerank } from "./rerank";
import { rrf } from "./rrf";
import { nearestPublished } from "./vector";

export { invalidateRetrievalCache } from "./cache";

export type Via = "bm25" | "vector" | "graph";
/** `unit` carries its id. Answer text comes from `unit.published`, never from the working copy. */
export type Candidate = { unit: Unit & { id: string }; rerankScore: number; via: Via[] };
export type RetrievalResult = {
  candidates: Candidate[];
  topScore: number;
  belowThreshold: boolean;
  languageFallback: boolean;
  steps: TraceStep[];
  /** The question's embedding from the meaning search, when it ran, so later steps need not embed it again. */
  queryEmbedding?: number[];
};

const LIST_SIZE = 10;

/** Runs one step and traces it. A failure is traced as an error step and `fallback` is used. The AI cap is rethrown. */
async function timed<T>(
  steps: TraceStep[],
  name: string,
  fn: () => Promise<T>,
  describe: (r: T) => Pick<TraceStep, "detail" | "scores" | "unitIds">,
  fallback: { value: T; detail: string },
): Promise<T> {
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  try {
    const result = await fn();
    steps.push({ name, startedAt, ms: Date.now() - t0, status: "ok", ...describe(result) });
    return result;
  } catch (e) {
    if (e instanceof AiCapError) throw e;
    steps.push({ name, startedAt, ms: Date.now() - t0, status: "error", detail: fallback.detail });
    return fallback.value;
  }
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : /(s|x|z|ch|sh)$/.test(noun) ? "es" : "s"}`;

/**
 * Hybrid retrieval over published units: BM25 and vector search, reciprocal rank fusion, reranking, then graph
 * expansion. Only units with `retrievable == true` are read, and only from their `published` copy. Draft text,
 * newer working copies and retired units never appear.
 */
export async function retrieve(
  wsId: string,
  q: { text: string; kb: Kb; language: "en" | "es" },
): Promise<RetrievalResult> {
  const steps: TraceStep[] = [];
  const [snapshot, policy] = await Promise.all([loadSnapshot(wsId), getActivePolicy(wsId)]);
  const { edges } = snapshot;
  // Units past their review date turn stale here, on read (spec 7.13 expiry), and a unit the review rules stop
  // serving is recorded for display. Serving itself is decided below, by the same rule as the final check.
  const now = Date.now();
  const everyone = [...snapshot.units, ...(snapshot.offline ?? [])];
  const reasons = groupAutoOffline(everyone, snapshot.review ?? DEFAULT_REVIEW_SETTINGS, reviewExemption(policy.categoryMap, everyone), now);
  const marked = await markExpiredStale(wsId, snapshot.units, new Date(now), { reasonOf: (u) => reasons.get(u.id) ?? null });
  // Units past their expiry date, or past their review date and grace period when their type is set to go
  // offline, are left out (decision log 2026-12-01). Safety, handoff and contact pieces are never left out.
  const { snapshot: serving, dropped } = applyReviewRules({ ...snapshot, units: marked }, policy.categoryMap, now);
  const units = serving.units;
  // Only pieces this question could have used: its knowledge base, in its language or English (a stand in).
  const droppedHere = dropped.filter((d) => d.kb === q.kb && (d.language === q.language || d.language === "en"));
  if (droppedHere.length) {
    const byReason = (r: "review" | "expired") => droppedHere.filter((d) => d.reason === r).map((d) => d.id);
    steps.push({
      name: "retrieve.review",
      startedAt: new Date().toISOString(),
      ms: 0,
      status: "ok",
      detail: TRACE_COPY.reviewLeftOut(byReason("review"), byReason("expired")),
      unitIds: droppedHere.map((d) => d.id),
    });
  }
  const byId = new Map(units.map((u) => [u.id, u]));
  // An English unit stands in for a variant that is not published in the requested language.
  const hasVariant = new Set(units.filter((u) => u.language === q.language).map((u) => u.variantGroupId));
  const stand = (u: UnitWithId) => q.language !== "en" && u.language === "en" && !hasVariant.has(u.variantGroupId);
  const pool = units.filter((u) => u.kb === q.kb && (u.language === q.language || stand(u)));
  const poolIds = new Set(pool.map((u) => u.id));
  const searchLanguages: ("en" | "es")[] = pool.some(stand) ? [q.language, "en"] : [q.language];

  const keyword = await timed(
    steps,
    "retrieve.bm25",
    async () => bm25(pool.map((u) => ({ id: u.id, text: u.published!.searchText })), q.text, LIST_SIZE),
    (r) => ({ detail: `${count(r.length, "match")} by keyword.`, unitIds: r.map((x) => x.id) }),
    { value: [], detail: "The keyword search could not run." },
  );
  let queryEmbedding: number[] | undefined;
  const semantic = await timed(
    steps,
    "retrieve.vector",
    async () => {
      [queryEmbedding] = await getAi().embed([q.text], wsId);
      const hits = await nearestPublished(wsId, queryEmbedding, q.kb, searchLanguages, LIST_SIZE);
      return hits.filter((h) => poolIds.has(h.id)).slice(0, LIST_SIZE);
    },
    (r) => ({ detail: `${count(r.length, "match")} by meaning.`, unitIds: r.map((x) => x.id) }),
    { value: [], detail: "The search by meaning was unavailable, so keyword results were used." },
  );
  const fused = await timed(
    steps,
    "fuse",
    async () => rrf([keyword, semantic]).slice(0, LIST_SIZE),
    (r) => ({ detail: `${count(r.length, "candidate")} after fusion.`, unitIds: r.map((x) => x.id) }),
    { value: [], detail: "The results could not be combined." },
  );

  const fusedUnits = fused.map((f) => byId.get(f.id)).filter((u): u is UnitWithId => !!u && u.retrievable && !!u.published);
  const ranked = await timed(
    steps,
    "rerank",
    () => rerank(wsId, q.text, fusedUnits),
    (r) => ({
      detail: `Kept the best ${r.length}.`,
      unitIds: r.map((x) => x.unit.id),
      scores: Object.fromEntries(r.map((x) => [x.unit.id, x.score])),
    }),
    {
      // Unranked results are never trusted: they keep the fused order with a score of 0, so the threshold is not met.
      value: fusedUnits.slice(0, RERANK_KEEP).map((unit) => ({ unit, score: 0 })),
      detail: "Ranking was unavailable, so the results were left unranked.",
    },
  );

  const rankFailed = steps[steps.length - 1].status === "error";
  const inBm25 = new Set(keyword.map((x) => x.id));
  const inVector = new Set(semantic.map((x) => x.id));
  const candidates: Candidate[] = ranked.map((r) => ({
    unit: r.unit,
    rerankScore: r.score,
    via: [...(inBm25.has(r.unit.id) ? (["bm25"] as const) : []), ...(inVector.has(r.unit.id) ? (["vector"] as const) : [])],
  }));
  const topScore = candidates.reduce((m, c) => Math.max(m, c.rerankScore), 0);
  const { retrievalMin } = await getThresholds(wsId);
  const belowThreshold = rankFailed || topScore < retrievalMin;

  if (!belowThreshold) {
    const extra = await timed(
      steps,
      "graph",
      async () =>
        expandGraph(
          candidates.map((c) => c.unit),
          new Set(candidates.map((c) => c.unit.id)),
          edges,
          byId,
          (u) => u.language === q.language || stand(u),
        ),
      (r) => ({ detail: `Added ${count(r.length, "linked unit")}.`, unitIds: r.map((u) => u.id) }),
      { value: [], detail: "Linked units could not be added." },
    );
    for (const unit of extra) candidates.push({ unit, rerankScore: 0, via: ["graph"] });
  }

  const languageFallback = candidates.some((c) => c.unit.language !== q.language);
  if (languageFallback) {
    steps.push({
      name: "language",
      startedAt: new Date().toISOString(),
      ms: 0,
      status: "ok",
      detail: "Some units have no published Spanish version, so the English version was used.",
    });
  }

  return { candidates, topScore, belowThreshold, languageFallback, steps, ...(queryEmbedding ? { queryEmbedding } : {}) };
}
