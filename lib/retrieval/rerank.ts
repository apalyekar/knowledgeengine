import { getAi } from "@/lib/ai/ai";
import type { UnitWithId } from "./cache";

export const RERANK_KEEP = 5;
const CONTENT_LIMIT = 6000;

/** Reranks fused candidates by their published text and keeps the best `keep`, highest score first. */
export async function rerank(
  wsId: string,
  query: string,
  units: UnitWithId[],
  keep: number = RERANK_KEEP,
): Promise<{ unit: UnitWithId; score: number }[]> {
  if (units.length === 0) return [];
  const byId = new Map(units.map((u) => [u.id, u]));
  const ranked = await getAi().rank(
    query,
    units.map((u) => ({ id: u.id, title: u.published!.title, content: u.published!.searchText.slice(0, CONTENT_LIMIT) })),
    wsId,
  );
  return ranked
    .filter((r) => byId.has(r.id))
    .sort((a, b) => b.score - a.score)
    .slice(0, keep)
    .map((r) => ({ unit: byId.get(r.id)!, score: r.score }));
}
