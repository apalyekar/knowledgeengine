import "server-only";
import type { Unit } from "@/lib/domain/schemas";
import {
  effectiveExpiresAt,
  effectiveReviewBy,
  groupAutoOffline,
  offlineFrom,
  reviewExemption,
  reviewStatus,
  type ReviewStatus,
} from "@/lib/drift/serving";
import { getActivePolicy } from "@/lib/risk/policy";
import { addDays, businessDateOf, businessToday, endOfBusinessDay } from "@/lib/settings/businessDate";
import { defaultReviewBy, type OverdueAction, type ReviewSettings } from "@/lib/settings/reviewRules";
import { getReviewSettings } from "@/lib/settings/reviewSettings";

type Row = Unit & { id: string };

/** The workspace's review rules and the fixed safety exemption, for screens that show review status. */
export type ReviewContext = {
  rules: ReviewSettings;
  exempt: (u: Pick<Row, "id" | "variantGroupId">) => boolean;
  /** Units the group aware serving predicate stops now, with the reason. */
  stopped: Map<string, "review" | "expired">;
};

/** Reads the rules and the active risk policy. `units` must include the policy's units, for their variants. */
export async function loadReviewContext(wsId: string, units: readonly Row[]): Promise<ReviewContext> {
  const [rules, policy] = await Promise.all([getReviewSettings(wsId), getActivePolicy(wsId)]);
  const exempt = reviewExemption(policy.categoryMap, units);
  const live = units.filter((u) => u.status !== "retired");
  return { rules, exempt, stopped: groupAutoOffline(live, rules, exempt) };
}

/** What the library and the editor show about one unit's dates. Plain data, so it can go to a client component. */
export type UnitReviewView = {
  /** Null for a retired unit or one never published: nothing is served, so nothing can be overdue. */
  status: ReviewStatus | null;
  /** The dates that apply now (the earlier of the working and published copies). */
  reviewBy: string;
  expiresAt: string | null;
  /** A later review date on the working copy that takes effect when the new version is published. */
  pendingReviewBy: string | null;
  overdueAction: OverdueAction;
  graceDays: number;
  periodMonths: number;
  /** Safety, handoff and contact pieces: never taken offline by a date. */
  exempt: boolean;
  /** When the unit stops serving once overdue, for types set to go offline. */
  offlineFrom: string | null;
  /** The date Renew sets: today plus the type's default review period, kept before the expiry; null when none is left. */
  suggestedReviewBy: string | null;
};

export function unitReviewView(u: Row, ctx: ReviewContext, now: Date = new Date()): UnitReviewView {
  const exempt = ctx.exempt(u);
  const reviewBy = effectiveReviewBy(u);
  const from = exempt ? null : offlineFrom(u, ctx.rules);
  const served = u.published !== null && u.status !== "retired";
  // A unit whose language variant stopped serving stops too (the group stops together).
  const groupReason = ctx.stopped.get(u.id);
  const own = served ? reviewStatus(u, ctx.rules, exempt, now.getTime()) : null;
  const status = own && groupReason && own !== "offline_expired" ? (groupReason === "expired" ? "offline_expired" : "offline_review") : own;
  return {
    status,
    reviewBy,
    expiresAt: effectiveExpiresAt(u),
    pendingReviewBy: u.reviewBy !== reviewBy && Date.parse(u.reviewBy) > Date.parse(reviewBy) ? u.reviewBy : null,
    overdueAction: ctx.rules.onOverdue[u.type],
    graceDays: ctx.rules.graceDays,
    periodMonths: ctx.rules.periodMonths[u.type],
    exempt,
    offlineFrom: from !== null && Number.isFinite(from) ? new Date(from).toISOString() : null,
    suggestedReviewBy: renewDate(u, ctx, now),
  };
}

/** Consumers (advocates) see served knowledge only: a unit the review or expiry rule stopped is hidden like one taken offline. */
export const stoppedByReview = (view: Pick<UnitReviewView, "status">) => view.status === "offline_review" || view.status === "offline_expired";

/**
 * The date Renew sets: today plus the type's default period, but never on or after the expiry date that applies
 * (it would be refused); null when no date before the expiry is left, so the expiry has to move first.
 */
function renewDate(u: Row, ctx: ReviewContext, now: Date): string | null {
  const suggested = defaultReviewBy(u.type, ctx.rules, now);
  const expiry = u.expiresAt;
  if (!expiry || Date.parse(suggested) < Date.parse(expiry)) return suggested;
  const dayBefore = endOfBusinessDay(addDays(businessDateOf(expiry), -1));
  return businessDateOf(dayBefore) >= businessToday(now.getTime()) ? dayBefore : null;
}
