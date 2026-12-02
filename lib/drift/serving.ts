import type { Unit } from "@/lib/domain/schemas";
import { addDays, businessDateOf, endOfBusinessDay } from "@/lib/settings/businessDate";
import { DAY_MS, DUE_SOON_DAYS, type ReviewRules } from "@/lib/settings/reviewRules";

type ServingUnit = Pick<Unit, "published" | "servingState" | "sourceChange">;

/** A published unit marked stale by a document change that no publish has settled yet. */
export const sourceChangePending = (u: ServingUnit): boolean =>
  u.published !== null && u.servingState === "stale" && Boolean(u.sourceChange);

/**
 * Whether publishing `version` settles the pending change by itself: it is the drift proposal or a later version.
 * Working versions are linear (each edit builds on the current working copy), so a later version descends from it.
 */
export const reflectsSourceChange = (u: Pick<Unit, "sourceChange">, version: number): boolean => {
  const proposed = u.sourceChange?.proposedVersion;
  return proposed !== undefined && version >= proposed;
};

/** The final approver must confirm the publish reflects the document change before the stale flag clears. */
export const needsSourceChangeConfirmation = (u: ServingUnit & Pick<Unit, "version">): boolean =>
  sourceChangePending(u) && !reflectsSourceChange(u, u.version);

/** The review date has passed (spec 7.13 expiry). */
export const reviewDatePassed = (u: Pick<Unit, "reviewBy">, now: number = Date.now()): boolean => {
  const t = Date.parse(u.reviewBy);
  return Number.isNaN(t) || t <= now;
};

/*
 * Review and expiry rules at serving time (decision log 2026-12-01). Computed on every read, never by a
 * scheduler, so a unit stops serving the moment its time is up on every instance.
 *
 * Dates: the working copy holds `reviewBy` and `expiresAt`, and the published copy records the dates it was
 * approved with. The earlier of the two applies, so an Author can bring a date forward at once (the safe
 * direction), while a later date (a renewal) only takes effect when the new version is approved and published.
 */

type DatedUnit = Pick<Unit, "type" | "reviewBy" | "expiresAt" | "published">;
export type ReviewRulesView = Pick<ReviewRules, "onOverdue" | "graceDays">;
/** Why a unit stopped serving on its own: its review date passed beyond the grace period, or it expired. */
export type AutoOfflineReason = "review" | "expired";
export type ReviewStatus = "current" | "due_soon" | "overdue" | "urgent" | "offline_review" | "offline_expired";

const time = (iso: string | null | undefined): number => (iso ? Date.parse(iso) : Number.NaN);
/**
 * A stored date as the calendar date it stands for: the end of that day in Central Time (decision log). Dates
 * saved before the calendar date convention (for example the seed's) are read the same way. An unreadable date
 * stays as it is and counts as already passed (fails closed).
 */
const asCalendarDay = (iso: string): string => (Number.isNaN(time(iso)) ? iso : endOfBusinessDay(businessDateOf(iso)));

const earliest = (dates: (string | null | undefined)[]): string | null => {
  const set = dates.filter((d): d is string => typeof d === "string" && d !== "");
  if (set.length === 0) return null;
  // An unreadable date sorts first, so it counts as already passed (fails closed).
  return asCalendarDay(set.reduce((a, b) => (Number.isNaN(time(a)) || time(a) <= time(b) ? a : b)));
};

/** The review date that applies now: the earlier of the working copy's and the published copy's. */
export const effectiveReviewBy = (u: DatedUnit): string => earliest([u.reviewBy, u.published?.reviewBy]) ?? u.reviewBy;

/** The expiry date that applies now, or null when none is set on either copy. */
export const effectiveExpiresAt = (u: DatedUnit): string | null => earliest([u.expiresAt, u.published?.expiresAt]);

const passed = (iso: string | null, now: number) => iso !== null && (Number.isNaN(time(iso)) || time(iso) <= now);

/** When an overdue unit of a type set to go offline stops serving: its review date plus the grace period. */
export function offlineFrom(u: DatedUnit, rules: ReviewRulesView): number | null {
  if (rules.onOverdue[u.type] !== "offline_after_grace") return null;
  const reviewBy = effectiveReviewBy(u);
  if (Number.isNaN(time(reviewBy))) return Number.NEGATIVE_INFINITY;
  // Calendar days in Central Time, so the grace period ends at midnight there across daylight saving changes.
  return time(endOfBusinessDay(addDays(businessDateOf(reviewBy), rules.graceDays)));
}

/**
 * The one serving predicate for review and expiry, used by retrieval and by the final serving check: why this
 * published unit must not be served now, or null when it may be. Exempt units (safety, handoff and contact
 * scripts, and every unit the active risk policy routes to, with their language variants) are never taken
 * offline by a date; they keep serving and are flagged as urgent for review instead.
 */
export function autoOfflineReason(u: DatedUnit, rules: ReviewRulesView, exempt: boolean, now: number = Date.now()): AutoOfflineReason | null {
  if (exempt || u.published === null) return null;
  if (passed(effectiveExpiresAt(u), now)) return "expired";
  const from = offlineFrom(u, rules);
  if (from !== null && from <= now) return "review";
  return null;
}

/** What the library and the editor show about a unit's review and expiry dates. */
export function reviewStatus(u: DatedUnit, rules: ReviewRulesView, exempt: boolean, now: number = Date.now()): ReviewStatus {
  const off = autoOfflineReason(u, rules, exempt, now);
  if (off === "expired") return "offline_expired";
  if (off === "review") return "offline_review";
  const expiry = effectiveExpiresAt(u);
  const overdue = passed(effectiveReviewBy(u), now);
  if (exempt && (overdue || passed(expiry, now))) return "urgent";
  if (overdue) return "overdue";
  const soon = now + DUE_SOON_DAYS * DAY_MS;
  if (passed(effectiveReviewBy(u), soon) || passed(expiry, soon)) return "due_soon";
  return "current";
}

type PolicyRoutes = Record<string, { scriptUnitId: string; taskUnitId?: string }>;
type Grouped = { id: string; variantGroupId: string };

/** Every unit id the risk policy routes to: safety, handoff, identity and contact scripts and tasks. */
export function policyUnitIds(categoryMap: PolicyRoutes): string[] {
  const ids = new Set<string>();
  for (const route of Object.values(categoryMap)) {
    if (route?.scriptUnitId) ids.add(route.scriptUnitId);
    if (route?.taskUnitId) ids.add(route.taskUnitId);
  }
  return [...ids];
}

/**
 * The fixed safety rule (not configurable): returns whether a unit is exempt from being taken offline by a date.
 * `known` must include the policy's own units, so their language variants (same variant group) are exempt too.
 */
export function reviewExemption(categoryMap: PolicyRoutes, known: readonly Grouped[]): (u: Grouped) => boolean {
  const ids = new Set(policyUnitIds(categoryMap));
  const groups = new Set(known.filter((u) => ids.has(u.id)).map((u) => u.variantGroupId));
  return (u) => ids.has(u.id) || groups.has(u.variantGroupId);
}

/**
 * The serving predicate over language variant groups: a group stops together, like a manual take offline. A unit
 * stops when it, or any other unit in its variant group, stops (an expiry wins over a passed review date in the
 * reason). `units` must include every unit of the groups to judge. Returns the stopped unit ids with the reason.
 */
export function groupAutoOffline<U extends DatedUnit & Grouped>(
  units: readonly U[],
  rules: ReviewRulesView,
  exempt: (u: Grouped) => boolean,
  now: number = Date.now(),
): Map<string, AutoOfflineReason> {
  const byGroup = new Map<string, AutoOfflineReason>();
  for (const u of units) {
    const reason = autoOfflineReason(u, rules, exempt(u), now);
    if (!reason) continue;
    const prev = byGroup.get(u.variantGroupId);
    if (!prev || reason === "expired") byGroup.set(u.variantGroupId, reason);
  }
  const out = new Map<string, AutoOfflineReason>();
  if (byGroup.size === 0) return out;
  for (const u of units) {
    const reason = byGroup.get(u.variantGroupId);
    if (reason && u.published !== null && !exempt(u)) out.set(u.id, reason);
  }
  return out;
}
