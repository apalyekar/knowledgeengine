import { NextResponse, type NextRequest } from "next/server";
import { errorResponse, readAccess } from "@/lib/api/routeGuards";
import { INGEST_COPY } from "@/lib/copy/ingest";
import { loadJob, publicJob } from "@/lib/pipeline/ingest";

/** A running job that has not saved anything for this long is treated as dropped. */
const STALE_MS = 90_000;

/** Returns the persisted job, so the screen can show current state after a reload or a dropped stream. */
export async function GET(req: NextRequest, ctx: { params: Promise<{ jobId: string }> }) {
  try {
    const { wsId } = await readAccess(req);
    const { jobId } = await ctx.params;
    const job = await loadJob(wsId, jobId);
    if (!job) return NextResponse.json({ error: INGEST_COPY.notFound }, { status: 404 });
    const stale = job.status === "running" && Date.now() - Date.parse(job.updatedAt) > STALE_MS;
    return NextResponse.json({ ...publicJob(job), resumable: Boolean(job.gcsUri) && (job.interrupted || stale) });
  } catch (e) {
    return errorResponse(e);
  }
}
