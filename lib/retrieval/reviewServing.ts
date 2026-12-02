import { ws } from "@/lib/db/paths";
import { getStore } from "@/lib/db/store";
import type { RiskPolicy, Unit } from "@/lib/domain/schemas";
import { groupAutoOffline, policyUnitIds, reviewExemption, type AutoOfflineReason } from "@/lib/drift/serving";
import { DEFAULT_REVIEW_SETTINGS, normalizeReviewSettings } from "@/lib/settings/reviewRules";
import type { Snapshot, UnitWithId } from "./cache";

type CategoryMap = RiskPolicy["categoryMap"];
export type ReviewDropped = { id: string; reason: AutoOfflineReason; kb: Unit["kb"]; language: Unit["language"] };

/**
 * The snapshot as answers may use it now: units the review and expiry rules stopped serving move from `units` to
 * `offline`, so retrieval, graph expansion, scripts and required disclaimers all treat them like a piece taken
 * offline (a required disclaimer that stopped serving withholds the answer). Applied per read with the current
 * time, because a cached snapshot can be up to a minute old and a grace period can end within it.
 */
export function applyReviewRules(snapshot: Snapshot, categoryMap: CategoryMap, now: number = Date.now()): { snapshot: Snapshot; dropped: ReviewDropped[] } {
  const rules = snapshot.review ?? DEFAULT_REVIEW_SETTINGS;
  const everyone = [...snapshot.units, ...(snapshot.offline ?? [])];
  const reasons = groupAutoOffline(everyone, rules, reviewExemption(categoryMap, everyone), now);
  const keep: UnitWithId[] = [];
  const gone: UnitWithId[] = [];
  const dropped: ReviewDropped[] = [];
  for (const u of snapshot.units) {
    const reason = reasons.get(u.id);
    if (!reason) {
      keep.push(u);
      continue;
    }
    gone.push(u);
    dropped.push({ id: u.id, reason, kb: u.kb, language: u.language });
  }
  if (gone.length === 0) return { snapshot, dropped };
  return { snapshot: { ...snapshot, units: keep, offline: [...(snapshot.offline ?? []), ...gone] }, dropped };
}

/**
 * For the final serving check and single unit reads: which of `units` the review and expiry rules stop serving
 * now, read fresh (the rules document and the units' language variants, since a group stops together). Units the
 * risk policy routes to (and their translations) are exempt and need no read at all. Throws when a read fails,
 * so callers fail closed.
 */
export async function reviewOfflineIds(
  wsId: string,
  units: readonly (UnitWithId | null)[],
  categoryMap: CategoryMap,
  now: number = Date.now(),
): Promise<Map<string, AutoOfflineReason>> {
  const ids = new Set(policyUnitIds(categoryMap));
  const routed = (u: UnitWithId) => ids.has(u.id) || (u.translationOf !== null && ids.has(u.translationOf));
  const present = units.filter((u): u is UnitWithId => !!u && u.published !== null && !routed(u));
  const out = new Map<string, AutoOfflineReason>();
  if (present.length === 0) return out;
  const store = getStore();
  const groups = [...new Set(present.map((u) => u.variantGroupId))];
  const [raw, mates] = await Promise.all([
    store.get<unknown>(ws(wsId).reviewSettings()),
    Promise.all(groups.map((g) => store.list<Unit>(ws(wsId).units(), [["variantGroupId", "==", g]]))),
  ]);
  const rules = normalizeReviewSettings(raw);
  const everyone = new Map<string, UnitWithId>();
  for (const u of mates.flat()) everyone.set(u.id, u);
  for (const u of present) everyone.set(u.id, u);
  const all = [...everyone.values()].filter((u) => u.status !== "retired");
  const policyIds = [...ids];
  const known = all.filter((u) => policyIds.includes(u.id));
  const reasons = groupAutoOffline(all, rules, reviewExemption(categoryMap, known), now);
  for (const u of present) {
    const reason = reasons.get(u.id);
    if (reason) out.set(u.id, reason);
  }
  return out;
}
