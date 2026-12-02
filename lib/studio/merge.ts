import type { Actor } from "@/lib/governance/common";
import { mergeRefusal } from "@/lib/governance/merge";
import type { UnitDetail } from "./data";

/** What the merge panel needs for a flagged pair, or null when there is nothing to merge yet. */
export type MergeChoice = {
  unit: { id: string; title: string };
  other: { id: string; title: string };
  recommendedId: string;
  isScript: boolean;
  mustKeepId: string | null;
  allowed: boolean;
};

/**
 * The merge decision for a unit's flagged duplicate. A conflicting pair has no merge until Legal or Clinical
 * resolves it; after that the authoritative unit must be kept. `allowed` uses the same gate as the server
 * (scripts need Legal), so the panel never offers what the merge route would refuse.
 */
export function mergeChoice(detail: UnitDetail, actor: Actor): MergeChoice | null {
  const dup = detail.duplicate;
  if (!dup) return null;
  const conflicting = dup.difference === "conflicting_facts";
  if (conflicting && !dup.resolution) return null;
  return {
    unit: { id: detail.unit.id, title: detail.unit.title },
    other: { id: dup.other.id, title: dup.other.title },
    recommendedId: dup.resolution?.authoritativeUnitId ?? dup.recommendedId,
    isScript: detail.unit.type === "script" || dup.other.type === "script",
    mustKeepId: conflicting ? (dup.resolution?.authoritativeUnitId ?? null) : null,
    allowed: mergeRefusal(actor, [detail.unit, dup.other], conflicting) === null,
  };
}
