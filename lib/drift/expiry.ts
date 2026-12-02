import { ws } from "@/lib/db/paths";
import { getStore } from "@/lib/db/store";
import type { Unit } from "@/lib/domain/schemas";
import { AUDIT_ACTIONS, audit } from "@/lib/governance/audit";
import { invalidateRetrievalCache } from "@/lib/retrieval/cache";
import { effectiveExpiresAt, effectiveReviewBy, type AutoOfflineReason } from "./serving";

type Row = Unit & { id: string };
/**
 * Why each unit stops serving now (the group aware serving predicate, safety exemption applied), when the caller
 * has it; without it only staleness is recorded.
 */
export type ReviewContext = { reasonOf: (u: Row) => AutoOfflineReason | null };

const passed = (iso: string | null, now: number) => iso !== null && !(Date.parse(iso) > now);

/** Live and published, and its review or expiry date has passed. */
const expired = (u: Unit, now: number) =>
  u.status !== "retired" && u.published !== null && u.servingState === "live" && (passed(effectiveReviewBy(u), now) || passed(effectiveExpiresAt(u), now));

/** What the stored `reviewOffline` record should become: a new reason, cleared, or unchanged (undefined). */
function offlineChange(u: Row, review?: ReviewContext): { reason: AutoOfflineReason } | null | undefined {
  if (!review || u.status === "retired") return undefined;
  const reason = review.reasonOf(u);
  if (reason && u.reviewOffline?.reason !== reason) return { reason };
  if (!reason && u.reviewOffline) return null;
  return undefined;
}

/**
 * Spec 7.13 expiry, checked lazily on read (no scheduler). A published unit past its review or expiry date is
 * marked stale: advocates see "Update pending review". With the review rules, a unit the serving rules stopped
 * serving gets a `reviewOffline` record and one audit event, and the record is cleared once the rule no longer
 * applies. These writes are for display and the audit log only: serving is decided by `autoOfflineReason` on
 * every read. Returns the units as they should be shown now. A failed write is logged and never fails the read.
 */
export async function markExpiredStale<T extends Row>(wsId: string, units: T[], now: Date = new Date(), review?: ReviewContext): Promise<T[]> {
  const at = now.getTime();
  const due = units.filter((u) => expired(u, at) || offlineChange(u, review) !== undefined);
  if (due.length === 0) return units;
  const store = getStore();
  let changed = false;
  const updates = new Map<string, Partial<Unit>>();
  for (const u of due) {
    try {
      const path = ws(wsId).unit(u.id);
      const result = await store.runTransaction(async (tx) => {
        const cur = await tx.get<Unit>(path);
        if (!cur) return null;
        const row = { ...cur, id: u.id };
        const patch: Partial<Unit> = {};
        if (expired(cur, at)) patch.servingState = "stale";
        const off = offlineChange(row, review);
        if (off !== undefined) patch.reviewOffline = off ? { reason: off.reason, at: now.toISOString() } : null;
        if (Object.keys(patch).length === 0) return null;
        tx.update(path, patch);
        return { cur, patch };
      });
      if (!result) continue;
      changed = true;
      updates.set(u.id, result.patch);
      const { cur, patch } = result;
      if (patch.servingState === "stale") {
        await audit(wsId, {
          actorId: "system:expiry",
          actorRole: "system",
          action: AUDIT_ACTIONS.unit_review_expired,
          targetType: "unit",
          targetId: u.id,
          before: { servingState: "live" },
          after: { servingState: "stale", reviewBy: effectiveReviewBy(cur), expiresAt: effectiveExpiresAt(cur) },
        });
      }
      if (patch.reviewOffline) {
        await audit(wsId, {
          actorId: "system:expiry",
          actorRole: "system",
          action: AUDIT_ACTIONS.unit_review_offline,
          targetType: "unit",
          targetId: u.id,
          before: { reviewOffline: cur.reviewOffline?.reason ?? null },
          after: { reviewOffline: patch.reviewOffline.reason, reviewBy: effectiveReviewBy(cur), expiresAt: effectiveExpiresAt(cur) },
        });
      }
    } catch (e) {
      console.error("Expiry check failed", e instanceof Error ? e.name : "error");
    }
  }
  if (changed) invalidateRetrievalCache(wsId);
  return units.map((u) => (updates.has(u.id) ? { ...u, ...updates.get(u.id) } : u));
}
