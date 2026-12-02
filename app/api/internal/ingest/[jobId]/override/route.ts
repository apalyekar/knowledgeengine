import { NextResponse, type NextRequest } from "next/server";
import { errorResponse, ndjsonResponse, writeAccess } from "@/lib/api/routeGuards";
import { INGEST_COPY } from "@/lib/copy/ingest";
import { hooksForJob } from "@/lib/drift/hooks";
import { jobSourceRemoved, loadJob, runIngest } from "@/lib/pipeline/ingest";
import { getOriginal } from "@/lib/storage/blobStore";

export const maxDuration = 300;

/** An admin continues a job stopped at the security screen, with a reason that is written to the audit log. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ jobId: string }> }) {
  try {
    const { session, wsId } = await writeAccess(req, "resetWorkspace");
    const { jobId } = await ctx.params;
    const body = (await req.json().catch(() => null)) as { reason?: unknown } | null;
    const reason = typeof body?.reason === "string" ? body.reason.trim().slice(0, 500) : "";
    if (!reason) return NextResponse.json({ error: INGEST_COPY.reasonRequired }, { status: 400 });

    const job = await loadJob(wsId, jobId);
    if (!job) return NextResponse.json({ error: INGEST_COPY.notFound }, { status: 404 });
    // A removed document is never brought back by continuing one of its uploads.
    if (await jobSourceRemoved(wsId, job)) return NextResponse.json({ error: INGEST_COPY.sourceRemoved }, { status: 409 });
    const security = job.steps.find((s) => s.name === "security_screen");
    if (security?.status !== "stopped" || job.stopReason !== "security" || job.interrupted || !job.gcsUri) {
      return NextResponse.json({ error: INGEST_COPY.notOverridable }, { status: 409 });
    }
    const bytes = await getOriginal(job.gcsUri);
    if (!bytes) return NextResponse.json({ error: INGEST_COPY.notResumable }, { status: 409 });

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
          resumeFrom: "phi_scrub",
          overrideReason: reason,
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
