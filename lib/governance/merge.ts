import { z } from "zod";
import { invalidateRetrievalCache } from "@/lib/retrieval/cache";
import { bumpContentGeneration } from "@/lib/retrieval/generation";
import { HttpError } from "@/lib/auth/guard";
import { GOVERNANCE_COPY } from "@/lib/copy/governance";
import { ws } from "@/lib/db/paths";
import { getStore } from "@/lib/db/store";
import type { Edge, Source, Unit } from "@/lib/domain/schemas";
import { can, type Action } from "@/lib/auth/permissions";
import { AUDIT_ACTIONS, audit, auditDenied } from "./audit";
import { currentResolution, duplicateEvidence } from "./workflow";
import { assertPersona, governedTransaction, loadUnit, nowIso, type Actor, type UnitWithId } from "./common";
import { readReviews, requiredStages, reviewId } from "./reviews";

/** 1 when any of the unit's sources is a live source with a source of record reference, else 0. */
async function authority(wsId: string, unit: Unit): Promise<number> {
  const store = getStore();
  for (const id of new Set(unit.sourceRefs.map((r) => r.sourceId))) {
    const src = await store.get<Source>(ws(wsId).source(id));
    if (src && src.status !== "retired" && src.sourceOfRecord.reference.trim() !== "") return 1;
  }
  return 0;
}

/**
 * Spec 7.6: the recommended canonical unit is the one with the more authoritative source of record; ties go
 * to the more recently updated unit, then to the lower id so the answer is stable.
 */
export async function recommendCanonical(wsId: string, aId: string, bId: string): Promise<string> {
  const [a, b] = await Promise.all([loadUnit(wsId, aId), loadUnit(wsId, bId)]);
  const [sa, sb] = await Promise.all([authority(wsId, a), authority(wsId, b)]);
  if (sa !== sb) return sa > sb ? a.id : b.id;
  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt ? a.id : b.id;
  return a.id < b.id ? a.id : b.id;
}

const MergeInput = z.object({
  canonicalId: z.string().min(1).max(200),
  retiredId: z.string().min(1).max(200),
  rationale: z.string().max(1000).optional(),
});
export type MergeInput = z.infer<typeof MergeInput>;

/**
 * The permission a merge is missing, or null. Scripts need Legal. A legal or clinical class unit needs the
 * matching approver or a conflict resolver. A conflicting pair may also be merged by a resolver. Any other
 * pair needs the right to accept suggestions.
 */
export function mergeRefusal(
  actor: Actor,
  units: Pick<Unit, "type" | "regulatedClass">[],
  conflicting = false,
): Action | null {
  const may = (a: Action) => can(actor.role, a);
  if (units.some((u) => u.type === "script")) return may("approveLegal") ? null : "approveLegal";
  const legal = units.some((u) => u.regulatedClass === "legal");
  const clinical = units.some((u) => u.regulatedClass === "clinical");
  if (legal && !may("approveLegal") && !may("resolveConflict")) return "approveLegal";
  if (clinical && !may("approveClinical") && !may("resolveConflict")) return "approveClinical";
  if (legal || clinical) return null;
  if (may("acceptSuggestion") || (conflicting && may("resolveConflict"))) return null;
  return "acceptSuggestion";
}

const refKey = (r: Unit["sourceRefs"][number]) => `${r.sourceId}|${r.sourceVersion}|${r.sectionId}`;

/**
 * Merges a duplicate into the canonical unit: the duplicate is retired and stops serving, gets a
 * `duplicate_of` edge to the canonical unit, and its sourceRefs are appended to the canonical unit's so a
 * change in either source reaches it. The pair must have been flagged by the duplicate check; conflicting
 * facts need a current resolution and the authoritative unit kept. Script merges need Legal, legal and
 * clinical units need their approver or a resolver; keeping the non recommended unit needs a rationale.
 */
export async function mergeUnits(wsId: string, actor: Actor, input: MergeInput): Promise<void> {
  await mergeUnitsReturning(wsId, actor, input);
}

/** mergeUnits, returning the canonical unit after the merge (for the API response). */
export async function mergeUnitsReturning(wsId: string, actor: Actor, input: MergeInput): Promise<UnitWithId> {
  assertPersona(actor);
  const parsed = MergeInput.safeParse(input);
  if (!parsed.success) throw new HttpError(400, GOVERNANCE_COPY.badRequest);
  const { canonicalId, retiredId } = parsed.data;
  if (canonicalId === retiredId) throw new HttpError(400, GOVERNANCE_COPY.mergeSame);

  const [canonical, retired] = await Promise.all([loadUnit(wsId, canonicalId), loadUnit(wsId, retiredId)]);
  const target = { type: "unit", id: canonicalId };
  // Only a pair the duplicate check flagged on a current version can be merged.
  const [evC, evR] = await Promise.all([
    duplicateEvidence(wsId, canonicalId, canonical.version),
    duplicateEvidence(wsId, retiredId, retired.version),
  ]);
  const flags = [evC?.otherUnitId === retiredId ? evC : null, evR?.otherUnitId === canonicalId ? evR : null].filter(
    (e) => e !== null,
  );
  const conflicting = flags.some((e) => e.difference === "conflicting_facts");
  const refused = mergeRefusal(actor, [canonical, retired], conflicting);
  if (refused) {
    await auditDenied(wsId, actor, refused, target);
    throw new HttpError(403, GOVERNANCE_COPY.notAllowed);
  }
  if (canonical.type !== retired.type || canonical.kb !== retired.kb || canonical.language !== retired.language) {
    throw new HttpError(400, GOVERNANCE_COPY.mergeMismatch);
  }
  if (canonical.status === "retired" || retired.status === "retired") throw new HttpError(409, GOVERNANCE_COPY.mergeRetired);

  if (flags.length === 0) throw new HttpError(409, GOVERNANCE_COPY.mergeNotFlagged);

  // Conflicting facts merge only after Legal or Clinical resolved them, keeping the authoritative unit.
  let recommendedId: string;
  if (conflicting) {
    const resolution = await currentResolution(wsId, canonical, retired);
    if (!resolution) throw new HttpError(409, GOVERNANCE_COPY.mergeConflict);
    if (resolution.authoritativeUnitId !== canonicalId) throw new HttpError(409, GOVERNANCE_COPY.mergeKeepAuthoritative);
    recommendedId = canonicalId;
  } else {
    recommendedId = await recommendCanonical(wsId, canonicalId, retiredId);
  }
  const rationale = (parsed.data.rationale ?? "").trim();
  if (canonicalId !== recommendedId && !rationale) throw new HttpError(400, GOVERNANCE_COPY.mergeRationale);

  const p = ws(wsId);
  const updated = await governedTransaction(wsId, actor, { type: "unit", id: canonicalId }, async (tx) => {
    const c = await tx.get<Unit>(p.unit(canonicalId));
    const r = await tx.get<Unit>(p.unit(retiredId));
    if (!c || !r) throw new HttpError(404, GOVERNANCE_COPY.notFound);
    const stages = requiredStages(r);
    const reviews = await readReviews(tx, wsId, retiredId, r.version, stages);
    if (c.updatedAt !== canonical.updatedAt || r.updatedAt !== retired.updatedAt) {
      throw new HttpError(409, GOVERNANCE_COPY.changed);
    }

    const at = nowIso();
    const refs = new Map(c.sourceRefs.map((ref) => [refKey(ref), ref]));
    for (const ref of r.sourceRefs) if (!refs.has(refKey(ref))) refs.set(refKey(ref), ref);
    const canonicalOf = [...new Set([...(c.canonicalOf ?? []), retiredId])];
    const cPatch = { sourceRefs: [...refs.values()], canonicalOf, updatedAt: at };
    tx.update(p.unit(canonicalId), cPatch);
    // Retiring keeps any published copy for history but takes it out of retrieval.
    tx.update(p.unit(retiredId), { status: "retired", retrievable: false, updatedAt: at });
    const edge: Edge = { from: retiredId, to: canonicalId, type: "duplicate_of", createdBy: actor.personaId };
    tx.set(p.edge(`e_dup_${retiredId}_${canonicalId}`), edge);
    bumpContentGeneration(tx, wsId);
    for (const stage of stages) {
      if (reviews[stage] && reviews[stage].decision === null) tx.delete(p.review(reviewId(retiredId, r.version, stage)));
    }
    return { ...c, ...cPatch, id: canonicalId };
  });

  invalidateRetrievalCache(wsId);
  await audit(wsId, {
    actorId: actor.personaId,
    actorRole: actor.role,
    action: AUDIT_ACTIONS.units_merged,
    targetType: "unit",
    targetId: canonicalId,
    before: { retiredStatus: retired.status },
    after: { canonicalId, retiredId, recommendedId, rationale: rationale || null },
  });
  return updated;
}
