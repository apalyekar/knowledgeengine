import { ws } from "@/lib/db/paths";
import { getStore } from "@/lib/db/store";
import { Trace } from "@/lib/domain/schemas";

/** Trace ids are made by newTraceId: "tr_" and 24 hex characters. */
const TRACE_ID = /^tr_[a-f0-9]{24}$/;

/** A saved answer trace from the workspace, or null when the id is malformed, missing or not a valid trace. */
export async function getAnswerTrace(wsId: string, traceId: string): Promise<Trace | null> {
  if (!TRACE_ID.test(traceId)) return null;
  const doc = await getStore().get<unknown>(ws(wsId).trace(traceId));
  const parsed = Trace.safeParse(doc);
  return parsed.success ? parsed.data : null;
}
