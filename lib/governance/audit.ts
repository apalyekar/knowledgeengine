import "server-only";
import { randomUUID } from "node:crypto";
import { setOnDenied } from "@/lib/auth/guard";
import { roleForAction, type Action } from "@/lib/auth/permissions";
import { OWNER_PERSONA } from "@/lib/auth/personas";
import { getStore } from "@/lib/db/store";
import { ws } from "@/lib/db/paths";
import type { AuditEvent } from "@/lib/domain/schemas";

/**
 * Every audited action. Values equal keys; later tasks and the guided tour match on these exact names,
 * so never rename one.
 */
export const AUDIT_ACTIONS = {
  ingest_started: "ingest_started",
  ingest_completed: "ingest_completed",
  ingest_stopped: "ingest_stopped",
  ingest_override: "ingest_override",
  denied: "denied",
  unit_submitted: "unit_submitted",
  review_approved: "review_approved",
  review_changes_requested: "review_changes_requested",
  review_rejected: "review_rejected",
  unit_published: "unit_published",
  unit_edited: "unit_edited",
  units_merged: "units_merged",
  conflict_resolved: "conflict_resolved",
  checks_run: "checks_run",
  demo_state_loaded: "demo_state_loaded",
  workspace_reset: "workspace_reset",
  risk_policy_proposed: "risk_policy_proposed",
  risk_policy_approved: "risk_policy_approved",
  risk_policy_rejected: "risk_policy_rejected",
  drift_applied: "drift_applied",
  unit_marked_stale: "unit_marked_stale",
  unit_update_proposed: "unit_update_proposed",
  unit_source_changed: "unit_source_changed",
  unit_review_expired: "unit_review_expired",
  source_change_confirmed: "source_change_confirmed",
  source_removed: "source_removed",
  unit_taken_offline: "unit_taken_offline",
  unit_back_online: "unit_back_online",
  api_key_created: "api_key_created",
  api_key_revoked: "api_key_revoked",
  gap_drafted: "gap_drafted",
  gap_draft_replaced: "gap_draft_replaced",
  thresholds_updated: "thresholds_updated",
  review_settings_updated: "review_settings_updated",
  unit_review_offline: "unit_review_offline",
  answer_display_updated: "answer_display_updated",
} as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[keyof typeof AUDIT_ACTIONS];

/** The permission each audited action of a person uses, for the owner's audit role. Unlisted: "owner". */
const AUDIT_PERMISSION: Partial<Record<AuditAction, Action>> = {
  ingest_started: "ingest",
  ingest_completed: "ingest",
  ingest_stopped: "ingest",
  checks_run: "ingest",
  ingest_override: "resetWorkspace",
  unit_submitted: "submit",
  unit_edited: "editDraft",
  units_merged: "acceptSuggestion",
  conflict_resolved: "resolveConflict",
  demo_state_loaded: "resetWorkspace",
  workspace_reset: "resetWorkspace",
  risk_policy_proposed: "proposeRiskPolicy",
  risk_policy_approved: "approveRiskPolicy",
  risk_policy_rejected: "approveRiskPolicy",
  drift_applied: "simulateDrift",
  source_change_confirmed: "publish",
  unit_published: "publish",
  source_removed: "retireSource",
  api_key_created: "manageKeys",
  api_key_revoked: "manageKeys",
  gap_drafted: "draftGap",
  gap_draft_replaced: "draftGap",
  thresholds_updated: "editThresholds",
  review_settings_updated: "editSettings",
  answer_display_updated: "editSettings",
};

const STAGE_PERMISSION: Record<string, Action> = { peer: "approvePeer", legal: "approveLegal", clinical: "approveClinical" };

/**
 * The role an owner's audit entry names: the role whose permission the action used (a review decision names its
 * stage's role), or "owner" where no single role applies. A caller that knows the role better (publishing, which
 * uses the final stage's role) passes it, and that is kept.
 */
export function ownerAuditRole(event: Pick<AuditEvent, "action" | "after">): string {
  const after = event.after && typeof event.after === "object" ? (event.after as Record<string, unknown>) : {};
  const stage = typeof after.stage === "string" ? STAGE_PERMISSION[after.stage] : undefined;
  const permission = stage ?? AUDIT_PERMISSION[event.action as AuditAction];
  return (permission && roleForAction(permission)) || OWNER_PERSONA.role;
}

/**
 * Appends an event to the workspace audit log. The log is append only: this module has no update or
 * delete function, and every event gets a fresh id. Never put raw document text or personal data in an event.
 * The owner's events keep the actor id "owner" and name the role whose permission was used (ownerAuditRole).
 */
export async function audit(wsId: string, event: Omit<AuditEvent, "id" | "at">): Promise<void> {
  const id = randomUUID();
  const actorRole = event.actorId === OWNER_PERSONA.id && event.actorRole === OWNER_PERSONA.role ? ownerAuditRole(event) : event.actorRole;
  await getStore().set(ws(wsId).auditEvent(id), { ...event, actorRole, at: new Date().toISOString() });
}

/** Records a refused action. `attempted` names the permission or rule that refused it. */
export async function auditDenied(
  wsId: string,
  actor: { personaId: string; role: string },
  attempted: string,
  target: { type: string; id: string },
): Promise<void> {
  await audit(wsId, {
    actorId: actor.personaId,
    actorRole: actor.role,
    action: AUDIT_ACTIONS.denied,
    targetType: target.type,
    targetId: target.id,
    before: null,
    after: { attempted },
  });
}

// Route level role checks (requireAction with a workspace) write a denied event. The hook cannot be awaited,
// so a failed write is logged and never changes the 403 the caller gets.
setOnDenied((session, action, context) => {
  if (!context?.wsId) return;
  auditDenied(context.wsId, session, action, { type: "action", id: action }).catch((e: unknown) =>
    console.error("Denied audit failed", e instanceof Error ? e.name : "error"),
  );
});
