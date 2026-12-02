import type { IngestJob } from "@/lib/domain/schemas";

/** One file on the ingest screen: a server job, or a placeholder the server has not reported yet. */
export type JobView = IngestJob & {
  /** Stable React key; a placeholder keeps its key when the server assigns the job id. */
  key: string;
  resumable?: boolean;
  /** Shown before the server reports the file. */
  queued?: boolean;
  /** The batch ended before this file started. */
  notStarted?: boolean;
  /** The live stream dropped before the server reported this file; it may still be running on the server. */
  orphan?: boolean;
  /** The upload request got no response at all (for example a network failure), so the file can be sent again. */
  sendFailed?: boolean;
  /** List reads that found no job for an orphan after the rest of its batch had settled. */
  misses?: number;
  batch?: string;
};

export type ServerJob = IngestJob & { resumable?: boolean };

/** Reads with no match, once the batch has settled, before an orphan is shown as not started. */
export const ORPHAN_MISSES = 2;

export const isFinal = (j: Pick<JobView, "status">) => j.status === "passed" || j.status === "warning" || j.status === "stopped";
const settled = (j: JobView) => isFinal(j) || Boolean(j.resumable) || Boolean(j.notStarted) || Boolean(j.sendFailed);

/** After the stream ended normally, files it never reached were not started. */
export function endBatch(jobs: JobView[], batch: string): JobView[] {
  return jobs.map((j) => (j.batch === batch && j.queued ? { ...j, queued: false, orphan: false, notStarted: true } : j));
}

/** After the stream dropped, files it never reached may still be processed by the server: keep watching them. */
export function dropBatch(jobs: JobView[], batch: string): JobView[] {
  return jobs.map((j) => (j.batch === batch && j.queued ? { ...j, orphan: true, misses: 0 } : j));
}

/** The upload request failed before any response: its queued files can be sent again. */
export function failBatch(jobs: JobView[], batch: string): JobView[] {
  return jobs.map((j) => (j.batch === batch && j.queued ? { ...j, queued: false, orphan: false, sendFailed: true } : j));
}

/** Puts a failed batch's files back in the queue before sending them again. */
export function retryBatch(jobs: JobView[], batch: string): JobView[] {
  return jobs.map((j) => (j.batch === batch && j.sendFailed ? { ...j, sendFailed: false, queued: true } : j));
}

export const hasOrphans = (jobs: JobView[]) => jobs.some((j) => j.orphan);

/**
 * Merges a fresh read of recent jobs (newest first) into the screen. Known jobs take the saved state. Each
 * orphan placeholder is matched, oldest server job first, to an unclaimed job with the same file name. An
 * orphan whose batch has otherwise settled and that still has no job after ORPHAN_MISSES reads is shown as
 * not started.
 */
export function reconcileJobs(jobs: JobView[], server: ServerJob[]): JobView[] {
  const byId = new Map(server.map((s) => [s.id, s]));
  const claimed = new Set(jobs.filter((j) => j.id).map((j) => j.id));
  const pool = [...server].reverse().filter((s) => !claimed.has(s.id));

  let next = jobs.map((j): JobView => {
    if (j.id && byId.has(j.id)) return { ...j, ...byId.get(j.id)! };
    if (!j.orphan) return j;
    const i = pool.findIndex((s) => s.fileName === j.fileName);
    if (i < 0) return j;
    const [match] = pool.splice(i, 1);
    return { ...j, ...match, queued: false, orphan: false, misses: 0 };
  });

  next = next.map((j) => {
    if (!j.orphan) return j;
    const batchSettled = next.filter((o) => o.batch === j.batch && !o.orphan).every(settled);
    if (!batchSettled) return j;
    const misses = (j.misses ?? 0) + 1;
    return misses >= ORPHAN_MISSES ? { ...j, orphan: false, queued: false, notStarted: true, misses } : { ...j, misses };
  });
  return next;
}
