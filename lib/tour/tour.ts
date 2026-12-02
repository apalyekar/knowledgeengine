/**
 * The guided tour from spec 7.2. Each step ticks itself from the workspace's audit events; step 5 also needs
 * the workspace's answers, because asking a question is traced rather than audited.
 */
import type { AuditEvent } from "@/lib/domain/schemas";
import { AUDIT_ACTIONS } from "@/lib/governance/audit";
import { TOUR_STEPS, type TourProgress } from "./steps";

export { TOUR_STEPS, type TourProgress, type TourStep } from "./steps";

/** An answer as the tour needs it: the channel, whether it answered, and which units it cited. */
export type TourAnswer = { channel: string; decision: "answered" | "abstained"; units?: readonly string[] };

/** The Rx explainer's source id in the committed published state ("Skip to published"). */
export const SEEDED_RX_SOURCE_ID = "rx-pricing";

/** Steps the "Skip to published" state stands in for (spec 7.2). */
const SKIPPED_STEPS = new Set([1, 2, 3, 4]);

/**
 * The tour's document: the Rx pricing sample, whose source id is "rx-pricing" (or "rx-pricing-2" and so on
 * when it is uploaded again after being removed). Other documents never tick the tour.
 */
export function isRxSourceId(id: unknown): boolean {
  return typeof id === "string" && /^rx-pricing(?:-\d+)?$/.test(id);
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/**
 * Which tour steps are done. Only events after the latest reset count (a reset also clears the log, so this
 * is a safeguard). "Demo state loaded" ticks steps 1 to 4 and makes the seeded Rx source the tour's document.
 */
export function tourProgress(auditEvents: readonly AuditEvent[], answers: readonly TourAnswer[] = []): TourProgress {
  const ordered = [...auditEvents].sort((a, b) => a.at.localeCompare(b.at));
  const lastReset = ordered.findLastIndex((e) => e.action === AUDIT_ACTIONS.workspace_reset);
  const events = ordered.slice(lastReset + 1);

  const skipped = events.some((e) => e.action === AUDIT_ACTIONS.demo_state_loaded);
  const rxSources = new Set<string>();
  if (skipped) rxSources.add(SEEDED_RX_SOURCE_ID);
  for (const e of events) {
    if (e.action !== AUDIT_ACTIONS.ingest_completed) continue;
    const after = record(e.after);
    if (isRxSourceId(after.sourceId)) rxSources.add(after.sourceId as string);
  }
  const isRxUnit = (id: unknown) => typeof id === "string" && [...rxSources].some((s) => id.startsWith(`u_${s}_`));

  const has = (action: string, test: (e: AuditEvent) => boolean = () => true) =>
    events.some((e) => e.action === action && test(e));
  const approvedAt = (stage: string) =>
    has(AUDIT_ACTIONS.review_approved, (e) => isRxUnit(e.targetId) && record(e.after).stage === stage);
  const answeredOn = (channel: string) =>
    answers.some((a) => a.channel === channel && a.decision === "answered" && (a.units ?? []).some(isRxUnit));

  const done: Record<number, boolean> = {
    1: has(AUDIT_ACTIONS.unit_submitted, (e) => isRxUnit(e.targetId)),
    2: approvedAt("peer"),
    3:
      has(AUDIT_ACTIONS.units_merged, (e) => {
        const after = record(e.after);
        return isRxUnit(e.targetId) || isRxUnit(after.canonicalId) || isRxUnit(after.retiredId);
      }) && approvedAt("legal"),
    4: approvedAt("clinical"),
    5: answeredOn("advocate") && answeredOn("member"),
    6: has(AUDIT_ACTIONS.drift_applied, (e) => e.targetType === "source" && rxSources.has(e.targetId)),
    7: has(AUDIT_ACTIONS.ingest_stopped, (e) => record(e.after).step === "security_screen"),
  };

  return TOUR_STEPS.map(({ step }) => ({ step, done: (skipped && SKIPPED_STEPS.has(step)) || done[step] === true }));
}
