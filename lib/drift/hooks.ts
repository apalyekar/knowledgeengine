import { DRIFT_COPY } from "@/lib/copy/drift";
import type { IngestHooks } from "@/lib/pipeline/ingest";

/** Ingest jobs started by drift carry this id prefix, so a resumed job keeps the drift hooks. */
export const DRIFT_JOB_PREFIX = "drift_";
export const isDriftJob = (jobId: string) => jobId.startsWith(DRIFT_JOB_PREFIX);

/**
 * A new version ingested by drift (spec 7.13) goes through the same ingest steps, except that it extracts no
 * new units: the existing units are compared with it and updated through review instead. Their checks run
 * when drift handles each affected unit.
 */
export const DRIFT_INGEST_HOOKS: IngestHooks = {
  extractUnits: async () => ({ count: 0, byType: {}, unitIds: [], note: DRIFT_COPY.ingestNote }),
  runChecksForSource: async () => ({ fails: 0, warns: 0, detail: DRIFT_COPY.checksNote }),
};

/** Uploads of a new version of a document in use carry this prefix (decision log: upload saves, apply compares). */
export const VERSION_JOB_PREFIX = "version_";
export const isVersionJob = (jobId: string) => jobId.startsWith(VERSION_JOB_PREFIX);

/**
 * A new version uploaded for a document in use is saved through the same ingest steps without extracting pieces.
 * The change is applied later from Document changes, where it can be resumed.
 */
export const VERSION_UPLOAD_HOOKS: IngestHooks = {
  extractUnits: async () => ({ count: 0, byType: {}, unitIds: [], note: DRIFT_COPY.versionSaved }),
  runChecksForSource: async () => ({ fails: 0, warns: 0, detail: DRIFT_COPY.versionChecksNote }),
};

/** The hooks for resuming or overriding an ingest job: drift or version hooks by job id, the defaults otherwise. */
export const hooksForJob = (jobId: string): IngestHooks | undefined =>
  isDriftJob(jobId) ? DRIFT_INGEST_HOOKS : isVersionJob(jobId) ? VERSION_UPLOAD_HOOKS : undefined;
