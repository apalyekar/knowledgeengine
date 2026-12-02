import { z } from "zod";
import { HttpError } from "@/lib/auth/guard";
import { can, type Action } from "@/lib/auth/permissions";
import { GOVERNANCE_COPY } from "@/lib/copy/governance";
import { ws } from "@/lib/db/paths";
import type { Review, Unit, UnitVersion } from "@/lib/domain/schemas";
import { hashVerbatim } from "@/lib/guardrails/verbatim";
import { AUDIT_ACTIONS, audit } from "./audit";
import { Denied, assertPersona, governedTransaction, nowIso, personaName, type Actor, type UnitWithId } from "./common";

export type Stage = Review["stage"];
export type Decision = NonNullable<Review["decision"]>;

/**
 * Spec 6.1: `none` needs peer review; clinical adds Clinical; legal and every script add Legal. A clinical
 * script (the R4 safety script, spec 7.17a) needs Clinical and then Legal, so Legal approves the verbatim text last.
 */
export function requiredStages(unit: Pick<Unit, "type" | "regulatedClass">): Stage[] {
  if (unit.type === "script" && unit.regulatedClass === "clinical") return ["peer", "clinical", "legal"];
  if (unit.type === "script" || unit.regulatedClass === "legal") return ["peer", "legal"];
  if (unit.regulatedClass === "clinical") return ["peer", "clinical"];
  return ["peer"];
}

/** The permission each stage needs. */
export const STAGE_ACTION: Record<Stage, Action> = {
  peer: "approvePeer",
  legal: "approveLegal",
  clinical: "approveClinical",
};

/** One review document per unit, version and stage, so approvals belong to exactly one version. */
export const reviewId = (unitId: string, version: number, stage: Stage) => `${unitId}__v${version}__${stage}`;

type Reader = { get<T>(path: string): Promise<T | null> };

/** The review documents of one unit version, by stage. Missing stages are absent. */
export async function readReviews(
  src: Reader,
  wsId: string,
  unitId: string,
  version: number,
  stages: Stage[],
): Promise<Partial<Record<Stage, Review>>> {
  const out: Partial<Record<Stage, Review>> = {};
  for (const stage of stages) {
    const r = await src.get<Review>(ws(wsId).review(reviewId(unitId, version, stage)));
    if (r) out[stage] = r;
  }
  return out;
}

export const allApproved = (stages: Stage[], reviews: Partial<Record<Stage, Review>>) =>
  stages.every((s) => reviews[s]?.decision === "approved");

const DecideInput = z.object({
  decision: z.enum(["approved", "changes_requested", "rejected"]),
  comment: z.string().max(2000).optional(),
  attestation: z.boolean().optional(),
});
export type DecideInput = z.infer<typeof DecideInput>;

const DECISION_AUDIT: Record<Decision, string> = {
  approved: AUDIT_ACTIONS.review_approved,
  changes_requested: AUDIT_ACTIONS.review_changes_requested,
  rejected: AUDIT_ACTIONS.review_rejected,
};

/**
 * Records one decision on the current stage of the unit's current version, in a transaction. The stage is
 * the first required stage without an approval; once fixed for a call it stays fixed across retries, so a
 * decision that lost a race reports who decided first instead of acting on the next stage.
 */
export async function decide(wsId: string, unitId: string, actor: Actor, input: DecideInput): Promise<UnitWithId> {
  assertPersona(actor);
  const parsed = DecideInput.safeParse(input);
  if (!parsed.success) throw new HttpError(400, GOVERNANCE_COPY.badRequest);
  const { decision, attestation } = parsed.data;
  const comment = (parsed.data.comment ?? "").trim();
  if (decision !== "approved" && !comment) throw new HttpError(400, GOVERNANCE_COPY.commentRequired);

  const p = ws(wsId);
  let pinned: { version: number; stage: Stage } | undefined;

  const { unit, before, stage } = await governedTransaction(wsId, actor, { type: "unit", id: unitId }, async (tx) => {
    const cur = await tx.get<Unit>(p.unit(unitId));
    if (!cur) throw new HttpError(404, GOVERNANCE_COPY.notFound);
    const stages = requiredStages(cur);
    const reviews = await readReviews(tx, wsId, unitId, cur.version, stages);
    const versionDoc = await tx.get<UnitVersion>(p.unitVersion(unitId, cur.version));
    if (pinned && pinned.version !== cur.version) throw new HttpError(409, GOVERNANCE_COPY.changed);

    const stage = pinned?.stage ?? stages.find((s) => reviews[s]?.decision !== "approved") ?? stages[stages.length - 1];
    pinned = { version: cur.version, stage };
    const review = reviews[stage];

    if (!can(actor.role, STAGE_ACTION[stage])) throw new Denied(STAGE_ACTION[stage]);
    // Two person rule: whoever submitted or wrote this version cannot decide on it.
    const authors = [review?.requestedBy, versionDoc?.createdBy].filter(Boolean);
    if (authors.includes(actor.personaId)) throw new Denied("two_person_review", GOVERNANCE_COPY.ownWork);
    // Separation of duties: one person decides at most one stage of a version. Each demo persona holds one approval
    // permission, so this only matters for the owner, who holds them all (owner decision 2026-12-01).
    if (stages.some((s) => s !== stage && reviews[s]?.decidedBy === actor.personaId)) {
      throw new Denied("one_stage_per_person", GOVERNANCE_COPY.oneStagePerPerson);
    }
    if (review?.decision) throw new HttpError(409, GOVERNANCE_COPY.alreadyDecided(personaName(review.decidedBy)));
    if (cur.status !== "in_review" || !review) throw new HttpError(409, GOVERNANCE_COPY.notInReview);
    if (stage === "legal" && decision === "approved" && attestation !== true) {
      throw new HttpError(400, GOVERNANCE_COPY.attestationRequired);
    }

    const at = nowIso();
    const decided: Review = {
      ...review,
      decidedBy: actor.personaId,
      decision,
      comment,
      attestation: attestation === true,
      decidedAt: at,
    };
    const status: Unit["status"] =
      decision === "approved"
        ? allApproved(stages, { ...reviews, [stage]: decided })
          ? "approved"
          : "in_review"
        : decision === "changes_requested"
          ? "changes_requested"
          : "draft";
    const patch: Partial<Unit> = { status, updatedAt: at };
    // The approved verbatim hash is computed only here, on Legal approval of a script.
    if (stage === "legal" && decision === "approved" && cur.body.type === "script") {
      patch.body = { ...cur.body, approvedTextHash: hashVerbatim(cur.body.lines.map((l) => l.text)) };
    }
    tx.set(p.review(reviewId(unitId, cur.version, stage)), decided);
    tx.update(p.unit(unitId), patch);
    return { unit: { ...cur, ...patch, id: unitId } as UnitWithId, before: cur.status, stage };
  });

  await audit(wsId, {
    actorId: actor.personaId,
    actorRole: actor.role,
    action: DECISION_AUDIT[decision],
    targetType: "unit",
    targetId: unitId,
    before: { status: before },
    after: { status: unit.status, stage, version: unit.version, ...(comment ? { comment } : {}) },
  });
  return unit;
}
