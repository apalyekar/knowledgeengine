import { HttpError } from "@/lib/auth/guard";
import { GOVERNANCE_COPY } from "@/lib/copy/governance";
import { SOURCES_SCREEN } from "@/lib/copy/studio";
import { ws } from "@/lib/db/paths";
import { getStore, type TxStore } from "@/lib/db/store";
import type { Edge, Review, Source, Unit } from "@/lib/domain/schemas";
import { invalidateRetrievalCache } from "@/lib/retrieval/cache";
import { bumpContentGeneration } from "@/lib/retrieval/generation";
import { AUDIT_ACTIONS, audit } from "./audit";
import { assertPersona, ensureCan, governedTransaction, nowIso, type Actor } from "./common";
import { readReviews, requiredStages, reviewId, type Stage } from "./reviews";

export type RemovalPlan = {
  /** Pieces whose only source is this document: retired, with open approvals withdrawn. */
  retire: string[];
  /** Pieces that also come from another document: they keep serving and lose only this document's references. */
  keep: string[];
  /** Of the retired pieces, those still draft, in review or with changes requested (nothing was served). */
  drafts: number;
  /**
   * Published disclaimers (with their language pair) that pieces staying in service require: they are not retired
   * and keep serving unchanged, so an answer that needs them never goes out without them (decision log).
   */
  held: string[];
};

export type RemovalResult = RemovalPlan & { alreadyRemoved: boolean; linksRemoved: number };

type UnitRow = Unit & { id: string };

/** An ingest job for this source that is still running (updated within this time) blocks removal. */
const RUNNING_JOB_MS = 2 * 60_000;
/** Passes over newly found pieces before giving up; each pass handles what the previous one could not see. */
const MAX_PASSES = 3;

const usesSource = (u: Pick<Unit, "sourceRefs">, sourceId: string) => u.sourceRefs.some((r) => r.sourceId === sourceId);

const isDisclaimerLink = (e: Edge) => e.type === "requires_disclaimer";

/**
 * Retire or keep, per variant pair: English and Spanish always reach the same decision. A pair is kept when any
 * member also comes from another document (a merge may have given only one language the other references);
 * otherwise every member that uses this document is retired. A published piece that a piece staying in service
 * links to as its required disclaimer is held instead, with its pair: it keeps serving unchanged, and so may the
 * disclaimers it requires in turn. `units` must include the pieces that link to the candidates.
 */
function decide(units: UnitRow[], sourceId: string, edges: Edge[]): RemovalPlan {
  const live = units.filter((u) => u.status !== "retired");
  const using = live.filter((u) => usesSource(u, sourceId));
  const groups = new Map<string, UnitRow[]>();
  for (const u of live) groups.set(u.variantGroupId, [...(groups.get(u.variantGroupId) ?? []), u]);
  const byId = new Map(units.map((u) => [u.id, u]));
  const keep: string[] = [];
  const retire = new Set<string>();
  for (const u of using) {
    const pair = groups.get(u.variantGroupId) ?? [u];
    const shared = pair.some((m) => m.sourceRefs.some((r) => r.sourceId !== sourceId));
    if (shared) keep.push(u.id);
    else retire.add(u.id);
  }
  // A piece stays in service when it is published, not retired and not about to be retired.
  const staysServing = (id: string) => {
    const u = byId.get(id);
    return !!u && u.status !== "retired" && !!u.published && !retire.has(id);
  };
  const held: string[] = [];
  for (let changed = true; changed; ) {
    changed = false;
    for (const id of [...retire]) {
      const u = byId.get(id)!;
      if (!retire.has(id) || !u.published) continue;
      if (!edges.some((e) => isDisclaimerLink(e) && e.to === id && staysServing(e.from))) continue;
      for (const m of groups.get(u.variantGroupId) ?? [u]) {
        if (retire.delete(m.id)) held.push(m.id);
      }
      changed = true;
    }
  }
  const retired = using.filter((u) => retire.has(u.id));
  // Never published: nothing was served, so nothing stops serving.
  return { retire: retired.map((u) => u.id), keep, drafts: retired.filter((u) => !u.published).length, held };
}

/** Ids of the pieces that link to any of `ids` as their required disclaimer. */
const linkingTo = (edges: Edge[], ids: Set<string>) => edges.filter((e) => isDisclaimerLink(e) && ids.has(e.to)).map((e) => e.from);

/** What removing a document would do, for the confirm dialog. The removal itself decides again in a transaction. */
export async function planSourceRemoval(wsId: string, sourceId: string): Promise<RemovalPlan> {
  const store = getStore();
  const [units, edges] = await Promise.all([store.list<UnitRow>(ws(wsId).units()), store.list<Edge>(ws(wsId).edges())]);
  return decide(units, sourceId, edges);
}

/** True while an ingest of this source is running, so removal and the ingest cannot race. */
async function ingestRunning(wsId: string, sourceId: string): Promise<boolean> {
  const jobs = await getStore().list<{ sourceId?: string; status: string; updatedAt: string; interrupted?: boolean }>(ws(wsId).ingestJobs());
  return jobs.some(
    (j) => j.sourceId === sourceId && (j.status === "running" || j.status === "pending") && !j.interrupted && Date.now() - Date.parse(j.updatedAt) < RUNNING_JOB_MS,
  );
}

/** Everything one removal pass needs, read inside the transaction before any write. */
type PassReads = {
  read: Map<string, UnitRow>;
  plan: RemovalPlan;
  reviews: Map<string, Partial<Record<Stage, Review>>>;
};

/** Reads each pair again inside the transaction, decides, and reads the open reviews of the pieces to retire. */
async function readPass(
  tx: TxStore,
  wsId: string,
  sourceId: string,
  ids: string[],
  pairs: Map<string, string[]>,
  edges: Edge[],
): Promise<PassReads> {
  const p = ws(wsId);
  const read = new Map<string, UnitRow>();
  const candidates = new Set([...ids, ...[...pairs.values()].flat()]);
  // The pieces that link to a candidate as their disclaimer are read too, so holding is decided on fresh data.
  for (const id of new Set([...candidates, ...linkingTo(edges, candidates)])) {
    const u = await tx.get<Unit>(p.unit(id));
    if (u) read.set(id, { ...u, id });
  }
  const plan = decide([...read.values()], sourceId, edges);
  const reviews = new Map<string, Partial<Record<Stage, Review>>>();
  for (const id of plan.retire) {
    const u = read.get(id)!;
    reviews.set(id, await readReviews(tx, wsId, id, u.version, requiredStages(u)));
  }
  return { read, plan, reviews };
}

/** Applies one decision from what readPass read. Writes only. */
function applyPass(tx: TxStore, wsId: string, sourceId: string, { read, plan, reviews: allReviews }: PassReads, at: string): RemovalPlan {
  const p = ws(wsId);
  for (const id of plan.retire) {
    const u = read.get(id)!;
    const reviews = allReviews.get(id) ?? {};
    for (const stage of requiredStages(u)) {
      const r = reviews[stage];
      if (r && r.decision === null) tx.delete(p.review(reviewId(id, u.version, stage)));
    }
    // Retiring keeps any published copy for history but takes it out of retrieval.
    tx.update(p.unit(id), { status: "retired", retrievable: false, updatedAt: at });
  }
  for (const id of plan.keep) {
    const u = read.get(id)!;
    let refs = u.sourceRefs.filter((r) => r.sourceId !== sourceId);
    if (refs.length === 0) {
      // A variant kept because its pair also comes from another document (a merge gave only one language the
      // other references) takes the pair's other references, so it is never left without a source.
      const pair = [...read.values()].filter((m) => m.variantGroupId === u.variantGroupId && m.id !== id);
      const seen = new Set<string>();
      refs = pair
        .flatMap((m) => m.sourceRefs.filter((r) => r.sourceId !== sourceId))
        .filter((r) => {
          const key = `${r.sourceId}|${r.sourceVersion}|${r.sectionId}`;
          return seen.has(key) ? false : (seen.add(key), true);
        });
    }
    tx.update(p.unit(id), { sourceRefs: refs, updatedAt: at });
  }
  return plan;
}

/**
 * Removes a document by retirement, never by deletion (decision log: remove a document): answers stop using its
 * pieces at once while the record and the audit stay. Refused while an ingest of the document is running.
 * The document is marked removed first, in the same transaction as the first pass, so a later ingest step or a
 * resume stops instead of bringing it back. Each pass decides again from the pieces as read inside its
 * transaction, per variant pair (a piece that gained another source meanwhile is kept), and pieces created after
 * the first look are handled by a further pass. Links to and from retired pieces are removed (merge history is
 * kept), the retrieval cache is cleared and the removal is audited with its counts. Legal or Admin
 * (retireSource). Running it again on a removed document changes nothing.
 */
export async function removeSource(wsId: string, actor: Actor, sourceId: string): Promise<RemovalResult> {
  assertPersona(actor);
  const target = { type: "source", id: sourceId };
  await ensureCan(wsId, actor, "retireSource", target);
  const store = getStore();
  const p = ws(wsId);
  const source = await store.get<Source>(p.source(sourceId));
  if (!source) throw new HttpError(404, GOVERNANCE_COPY.notFound);
  // A removed document is finished again on a rerun (a run may have stopped after marking it), never returned early.
  const wasRemoved = source.status === "retired";
  if (!wasRemoved && (await ingestRunning(wsId, sourceId))) throw new HttpError(409, SOURCES_SCREEN.removeBusy);

  const total: RemovalPlan = { retire: [], keep: [], drafts: 0, held: [] };
  const held = new Set<string>();
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const [units, edges] = await Promise.all([store.list<UnitRow>(p.units()), store.list<Edge>(p.edges())]);
    // Held disclaimers keep using the document on purpose, so later passes leave them alone.
    const pending = units.filter((u) => u.status !== "retired" && usesSource(u, sourceId) && !held.has(u.id));
    if (pending.length === 0 && (pass > 0 || wasRemoved)) break;
    const pairs = new Map<string, string[]>();
    for (const u of units) if (pending.some((x) => x.variantGroupId === u.variantGroupId)) pairs.set(u.variantGroupId, [...(pairs.get(u.variantGroupId) ?? []), u.id]);
    const plan = await governedTransaction(wsId, actor, target, async (tx) => {
      const at = nowIso();
      // Every read comes before the first write, as Firestore requires.
      const cur = await tx.get<Source>(p.source(sourceId));
      if (!cur) throw new HttpError(404, GOVERNANCE_COPY.notFound);
      const reads = await readPass(tx, wsId, sourceId, pending.map((u) => u.id), pairs, edges);
      if (cur.status !== "retired") tx.update(p.source(sourceId), { status: "retired", updatedAt: at });
      if (cur.status !== "retired" || reads.plan.retire.length || reads.plan.keep.length) bumpContentGeneration(tx, wsId);
      return applyPass(tx, wsId, sourceId, reads, at);
    });
    total.retire.push(...plan.retire);
    total.keep.push(...plan.keep);
    total.drafts += plan.drafts;
    for (const id of plan.held) {
      if (held.has(id)) continue;
      held.add(id);
      total.held.push(id);
    }
  }

  // Safe to repeat: links of every piece this document's removal retired, then one audit event. Pieces that
  // still use the document after the last pass (created while it ran) are logged and listed; a rerun handles them.
  const units = await store.list<UnitRow>(p.units());
  const stillPending = units.filter((u) => u.status !== "retired" && usesSource(u, sourceId) && !held.has(u.id)).map((u) => u.id);
  if (stillPending.length) console.warn("Document removal left pieces for a rerun", sourceId, stillPending.length);
  const retired = new Set([...total.retire, ...units.filter((u) => u.status === "retired" && usesSource(u, sourceId)).map((u) => u.id)]);
  // A disclaimer link from a piece that is not retired stays even if its disclaimer was retired: the answer then
  // withholds (the disclaimer cannot render) instead of falling back to a pool that may be empty.
  const notRetired = new Set(units.filter((u) => u.status !== "retired").map((u) => u.id));
  const edges = (await store.list<Edge & { id: string }>(p.edges())).filter(
    (e) =>
      e.type !== "duplicate_of" &&
      (retired.has(e.from) || retired.has(e.to)) &&
      !(isDisclaimerLink(e) && notRetired.has(e.from) && !retired.has(e.from)),
  );
  for (const e of edges) await store.delete(p.edge(e.id));
  // The links changed after the passes committed, so every instance reloads again.
  if (edges.length) await bumpContentGeneration(store, wsId);
  invalidateRetrievalCache(wsId);

  const audited = (await store.list<{ action: string; targetId: string }>(p.audit())).some(
    (e) => e.action === AUDIT_ACTIONS.source_removed && e.targetId === sourceId,
  );
  const nothingDone = wasRemoved && total.retire.length === 0 && total.keep.length === 0 && edges.length === 0;
  if (!audited || !nothingDone) {
    await audit(wsId, {
      actorId: actor.personaId,
      actorRole: actor.role,
      action: AUDIT_ACTIONS.source_removed,
      targetType: "source",
      targetId: sourceId,
      before: { status: source.status },
      after: {
        status: "retired",
        piecesRetired: total.retire.length,
        piecesKept: total.keep.length,
        linksRemoved: edges.length,
        retired: total.retire,
        kept: total.keep,
        ...(total.held.length ? { held: total.held } : {}),
        ...(wasRemoved ? { finishedOnRerun: true } : {}),
        ...(stillPending.length ? { stillPending } : {}),
      },
    });
  }
  return { ...total, alreadyRemoved: nothingDone, linksRemoved: edges.length };
}
