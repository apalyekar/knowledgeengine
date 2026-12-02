import { NextResponse, type NextRequest } from "next/server";
import { errorResponse, ndjsonResponse, writeAccess } from "@/lib/api/routeGuards";
import { INGEST_COPY } from "@/lib/copy/ingest";
import { hooksForJob } from "@/lib/drift/hooks";
import { jobSourceRemoved, loadJob, runIngest } from "@/lib/pipeline/ingest";
import { getOriginal } from "@/lib/storage/blobStore";

export const maxDuration = 300;

const STALE_MS = 90_000;

/** Restarts an interrupted job from its first unfinished step. Streams snapshots like the start route. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ jobId: string }> }) {
  try {
    const { session, wsId } = await writeAccess(req, "ingest");
    const { jobId } = await ctx.params;
    const job = await loadJob(wsId, jobId);
    if (!job) return NextResponse.json({ error: INGEST_COPY.notFound }, { status: 404 });
    // A removed document is never brought back by continuing one of its uploads.
    if (await jobSourceRemoved(wsId, job)) return NextResponse.json({ error: INGEST_COPY.sourceRemoved }, { status: 409 });
    const stale = job.status === "running" && Date.now() - Date.parse(job.updatedAt) > STALE_MS;
    const next = job.steps.find((s) => s.status !== "passed" && s.status !== "warning");
    if (!job.gcsUri || !(job.interrupted || stale) || !next) {
      return NextResponse.json({ error: INGEST_COPY.notResumable }, { status: 409 });
    }
    const bytes = await getOriginal(job.gcsUri);
    if (!bytes) return NextResponse.json({ error: INGEST_COPY.notResumable }, { status: 409 });
    const resumeFrom = next.name;
    return ndjsonResponse(async (emit) => {
      await runIngest(
        {
          wsId,
          actorId: session.personaId,
          actorRole: session.role,
          kb: job.kb,
          sourceOfRecord: job.sourceOfRecord || undefined,
          file: { name: job.fileName, bytes },
          jobId,
          resumeFrom,
          signal: req.signal,
          // A drift job (spec 7.13) keeps its own hooks, so resuming it never extracts a second set of units.
          hooks: hooksForJob(jobId),
        },
        emit,
      );
    });
  } catch (e) {
    return errorResponse(e);
  }
}
