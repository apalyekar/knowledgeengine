import "server-only";
import { ws } from "@/lib/db/paths";
import { getStore } from "@/lib/db/store";
import type { AuditEvent, Trace } from "@/lib/domain/schemas";
import { tourProgress, type TourProgress } from "./tour";

/** The workspace's tour progress, from its audit log and its answered traces. */
export async function loadTourProgress(wsId: string): Promise<TourProgress> {
  const store = getStore();
  const [events, answered] = await Promise.all([
    store.list<AuditEvent>(ws(wsId).audit()),
    store.list<Pick<Trace, "channel" | "decision" | "units" | "sample">>(ws(wsId).traces(), [["decision", "==", "answered"]]),
  ]);
  return tourProgress(
    events,
    // The seed's sample traces are not answers given in this workspace.
    answered.filter((t) => !t.sample).map((t) => ({ channel: t.channel, decision: t.decision, units: t.units ?? [] })),
  );
}
