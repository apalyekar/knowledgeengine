import { NextResponse, type NextRequest } from "next/server";
import { errorResponse, ndjsonResponse, readAccess, writeAccess } from "@/lib/api/routeGuards";
import { requireAction } from "@/lib/auth/guard";
import { recentJobs } from "@/lib/studio/data";
import { SHOWCASE_ID } from "@/lib/workspace/workspace";
import { INGEST_COPY } from "@/lib/copy/ingest";
import { Kb } from "@/lib/domain/schemas";
import { runBatch } from "@/lib/pipeline/batch";
import { isSampleKey, readSample } from "@/lib/pipeline/samples";
import { MAX_BYTES, type FileInput } from "@/lib/pipeline/textExtract";
import { MAX_FILES } from "@/lib/pipeline/batch";

export const maxDuration = 300;

/** Ten files at the size limit, plus room for form encoding. */
const MAX_BODY = MAX_FILES * MAX_BYTES + 1024 * 1024;

const bad = (message: string, status = 400) => NextResponse.json({ error: message }, { status });

/**
 * Starts ingest for one or more files and streams one IngestJob snapshot per line (NDJSON) until every job
 * ends. Multipart: files[], kb, sourceOfRecord. JSON: { sample, kb? }. All work happens while this request is
 * open, because the host throttles CPU once the response ends.
 */
export async function POST(req: NextRequest) {
  try {
    const { session, wsId } = await writeAccess(req, "ingest");
    const length = Number(req.headers.get("content-length") ?? 0);
    if (length > MAX_BODY) return bad(INGEST_COPY.overSize, 413);
    const type = req.headers.get("content-type") ?? "";
    let files: FileInput[] = [];
    let kbInput: unknown;
    let sourceOfRecord = "";

    if (type.includes("application/json")) {
      const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
      if (!body || !isSampleKey(body.sample)) return bad(INGEST_COPY.badRequest);
      const sample = await readSample(body.sample);
      if (!sample) return bad(INGEST_COPY.sampleMissing, 404);
      files = [{ name: sample.name, bytes: sample.bytes }];
      kbInput = body.kb ?? sample.kb;
      if (typeof body.sourceOfRecord === "string") sourceOfRecord = body.sourceOfRecord;
    } else {
      const form = await req.formData().catch(() => null);
      if (!form) return bad(INGEST_COPY.badRequest);
      for (const f of form.getAll("files")) {
        if (typeof f === "string") continue;
        if (f.size > MAX_BYTES) return bad(INGEST_COPY.overSize, 413);
        files.push({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) });
      }
      kbInput = form.get("kb");
      const sor = form.get("sourceOfRecord");
      if (typeof sor === "string") sourceOfRecord = sor.trim().slice(0, 300);
    }

    const kb = Kb.safeParse(kbInput);
    if (!kb.success || files.length === 0) return bad(INGEST_COPY.badRequest);

    return ndjsonResponse(async (emit) => {
      await runBatch(
        {
          wsId,
          actorId: session.personaId,
          actorRole: session.role,
          kb: kb.data,
          sourceOfRecord: sourceOfRecord || undefined,
          signal: req.signal,
        },
        files,
        emit,
      );
    });
  } catch (e) {
    return errorResponse(e);
  }
}

/**
 * Recent ingest jobs, newest first, with the same resumable rule as the job route. The ingest screen reads it
 * after a dropped stream to find the jobs the server kept running for files it had shown as queued.
 */
export async function GET(req: NextRequest) {
  try {
    const { session, wsId } = await readAccess(req);
    // A denial is audited in the visitor's workspace; the shared showcase is never written to.
    requireAction(session, "ingest", wsId === SHOWCASE_ID ? undefined : { wsId });
    return NextResponse.json({ jobs: await recentJobs(wsId, 20) });
  } catch (e) {
    return errorResponse(e);
  }
}
