import { randomUUID } from "node:crypto";
import { INGEST_COPY } from "@/lib/copy/ingest";
import { ws } from "@/lib/db/paths";
import { getStore } from "@/lib/db/store";
import type { IngestJob, Source } from "@/lib/domain/schemas";
import { VERSION_JOB_PREFIX, VERSION_UPLOAD_HOOKS } from "@/lib/drift/hooks";
import { runIngest, slugify, STEP_NAMES, type IngestContext } from "./ingest";
import type { FileInput } from "./textExtract";

/**
 * How an uploaded file is handled (decision log: re-upload and removed documents):
 * - "new": no document with this name, so a new document is created;
 * - "update": a document with this name is in use, so the file is saved as its next version, without extracting
 *   pieces; "Apply document change" on Document changes then compares it with the pieces (drift);
 * - a removed document with this name keeps its record, so the file starts a fresh document under a new id.
 */
export type UploadPlan = { kind: "new"; sourceId: string } | { kind: "update"; sourceId: string; fromVersion: number };

export async function planUpload(wsId: string, fileName: string): Promise<UploadPlan> {
  const store = getStore();
  const base = slugify(fileName);
  const existing = await store.get<Source>(ws(wsId).source(base));
  if (!existing) return { kind: "new", sourceId: base };
  if (existing.status === "retired") {
    for (let n = 2; ; n++) {
      const id = `${base}-${n}`;
      const other = await store.get<Source>(ws(wsId).source(id));
      if (!other) return { kind: "new", sourceId: id };
      if (other.status !== "retired") return other.currentVersion >= 1 && other.status !== "ingesting" ? { kind: "update", sourceId: id, fromVersion: other.currentVersion } : { kind: "new", sourceId: id };
    }
  }
  // A document that never finished its first version is simply ingested again under its id.
  if (existing.currentVersion < 1 || existing.status === "ingesting") return { kind: "new", sourceId: base };
  return { kind: "update", sourceId: base, fromVersion: existing.currentVersion };
}

export const MAX_FILES = 10;

/** A job that was never started, so it is shown but not saved. */
function notStarted(fileName: string, status: "stopped" | "pending", detail: string): IngestJob {
  return {
    id: randomUUID(),
    fileName,
    steps: STEP_NAMES.map((name) => ({
      name,
      status: name === "received" ? status : "pending",
      ...(name === "received" ? { detail } : {}),
    })),
    status,
  };
}

/**
 * Processes files one at a time, one job per file. Files past the tenth are listed as not started. When the
 * daily AI limit pauses a job, the rest wait with the paused message instead of starting.
 */
export async function runBatch(
  base: Omit<IngestContext, "file" | "jobId" | "resumeFrom" | "overrideReason">,
  files: FileInput[],
  emit: (job: IngestJob) => void,
): Promise<void> {
  let paused = false;
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    if (i >= MAX_FILES) {
      emit(notStarted(file.name, "stopped", INGEST_COPY.tooManyFiles));
      continue;
    }
    if (base.signal?.aborted) break;
    if (paused) {
      emit(notStarted(file.name, "pending", INGEST_COPY.paused));
      continue;
    }
    const plan = await planUpload(base.wsId, file.name);
    if (plan.kind === "update") {
      // Saved only: the change is applied from Document changes, where it has a lease and can be resumed.
      const job = await runIngest(
        {
          ...base,
          file,
          sourceId: plan.sourceId,
          jobId: `${VERSION_JOB_PREFIX}${plan.sourceId}_v${plan.fromVersion + 1}_${randomUUID().slice(0, 8)}`,
          hooks: VERSION_UPLOAD_HOOKS,
        },
        emit,
      );
      if (job.steps.some((s) => s.detail === INGEST_COPY.paused)) paused = true;
      continue;
    }
    const job = await runIngest({ ...base, file, sourceId: plan.sourceId, jobId: randomUUID() }, emit);
    if (job.steps.some((s) => s.detail === INGEST_COPY.paused)) paused = true;
  }
}
