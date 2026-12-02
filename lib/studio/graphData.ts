import "server-only";
import { ws } from "@/lib/db/paths";
import { getStore } from "@/lib/db/store";
import type { Edge, Source } from "@/lib/domain/schemas";
import { listIntents, listUnits } from "./data";
import { buildGraphData, type GraphData } from "./graph";
import { loadReviewContext, stoppedByReview, unitReviewView } from "./reviewView";

/**
 * The Knowledge Graph's one read per visit: the Knowledge library's loaders (units, intents and the review
 * context) plus edges and document titles, read in parallel with only the fields the graph needs. No AI calls.
 * Edges are read here rather than from the retrieval snapshot: that snapshot holds published pieces only, and
 * edges written at extraction (between drafts) do not reload it.
 */
export async function loadGraphData(wsId: string, consumer: boolean): Promise<GraphData> {
  const store = getStore();
  const [units, intents, edges, sources] = await Promise.all([
    listUnits(wsId),
    listIntents(wsId),
    store.list<Edge>(ws(wsId).edges(), undefined, undefined, undefined, { select: ["from", "to", "type"] }),
    store.list<Pick<Source, "title" | "status">>(ws(wsId).sources(), undefined, undefined, undefined, { select: ["title", "status"] }),
  ]);
  const ctx = await loadReviewContext(wsId, units);
  const now = new Date();
  const stopped = new Set(units.filter((u) => stoppedByReview(unitReviewView(u, ctx, now))).map((u) => u.id));
  return buildGraphData({ units, edges, intents, sources, stopped: (u) => stopped.has(u.id), consumer });
}
