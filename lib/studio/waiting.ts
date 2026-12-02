import { can } from "@/lib/auth/permissions";
import { PERSONAS, personaById } from "@/lib/auth/personas";
import { DRIFT_SCREEN } from "@/lib/copy/drift";
import type { Unit } from "@/lib/domain/schemas";
import { STAGE_ACTION } from "@/lib/governance/reviews";
import type { Stage } from "./status";

/** Who a drafted update waits for now, from the unit's current workflow stage (decision log 2026-12-01). */
export type WaitingKind = "author" | "peer" | "legal" | "clinical" | "publish";
export type WaitingFor = { kind: WaitingKind; names: string[] };

/**
 * The people who can act at a review stage: the demo personas whose role holds the stage's approval permission,
 * the same rule the Approvals queue uses (`can(role, STAGE_ACTION[stage])`).
 */
export function stageApprovers(stage: Stage): string[] {
  return PERSONAS.filter((p) => can(p.role, STAGE_ACTION[stage])).map((p) => p.name);
}

/**
 * Where a unit's update stands: with the author to edit or submit (a draft, returned changes, or a stale piece
 * with no new version yet), with the approver of its current review stage, or ready to publish once every
 * approval is in. `stage` is the current stage of a unit in review.
 */
export function waitingFor(unit: Pick<Unit, "status" | "version" | "published" | "ownerId">, stage: Stage | null): WaitingFor {
  if (unit.status === "in_review" && stage) return { kind: stage, names: stageApprovers(stage) };
  if (unit.status === "approved" && unit.published?.version !== unit.version) return { kind: "publish", names: [] };
  const owner = personaById(unit.ownerId);
  return { kind: "author", names: owner ? [owner.name] : [] };
}

/** "Waiting for Legal approver (Dana Ortiz)", or "Ready to publish". More than two names: the role only. */
export function waitingLine(w: WaitingFor): string {
  if (w.kind === "publish") return DRIFT_SCREEN.readyToPublish;
  const role = DRIFT_SCREEN.waitingRoles[w.kind];
  return w.names.length === 0 || w.names.length > 2 ? DRIFT_SCREEN.waitingFor(role) : DRIFT_SCREEN.waitingForPeople(role, w.names);
}

const ORDER: WaitingKind[] = ["author", "peer", "legal", "clinical", "publish"];

/** For the changes list: "1 with Legal approver, 2 with author", or "Done" when nothing waits. */
export function waitingSummary(list: readonly WaitingFor[]): string {
  if (list.length === 0) return DRIFT_SCREEN.waitingDone;
  const counts = new Map<WaitingKind, number>();
  for (const w of list) counts.set(w.kind, (counts.get(w.kind) ?? 0) + 1);
  return ORDER.filter((k) => counts.has(k))
    .map((k) => (k === "publish" ? DRIFT_SCREEN.readyCount(counts.get(k)!) : DRIFT_SCREEN.withRole(counts.get(k)!, DRIFT_SCREEN.waitingRoles[k])))
    .join(", ");
}
