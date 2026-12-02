import type { Edge } from "@/lib/domain/schemas";
import type { UnitWithId } from "./cache";

/** Edge types followed from a retrieved unit to the unit it needs. */
export const EXPANSION_EDGES: Edge["type"][] = ["requires_disclaimer", "uses", "explains"];
/** How many of the best units are expanded. */
export const EXPAND_TOP = 3;

/**
 * Neighbours of the kept units along requires_disclaimer, uses and explains edges. requires_disclaimer is followed
 * for every unit, the others for the top few. Only retrievable units that `allowed` accepts (the right language) are added, never one already among the candidates, and each at most once. Expansion adds
 * context; it never counts toward the threshold.
 */
export function expandGraph(
  top: UnitWithId[],
  exclude: Set<string>,
  edges: Edge[],
  units: Map<string, UnitWithId>,
  allowed: (unit: UnitWithId) => boolean,
): UnitWithId[] {
  const added = new Map<string, UnitWithId>();
  top.forEach((from, rank) => {
    for (const e of edges) {
      if (e.from !== from.id || !EXPANSION_EDGES.includes(e.type)) continue;
      // A required disclaimer always travels with its unit, whatever its rank.
      if (rank >= EXPAND_TOP && e.type !== "requires_disclaimer") continue;
      const to = units.get(e.to);
      if (!to || !to.retrievable || !to.published || !allowed(to)) continue;
      if (exclude.has(to.id) || added.has(to.id)) continue;
      added.set(to.id, to);
    }
  });
  return [...added.values()];
}
