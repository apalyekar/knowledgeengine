import { createHash } from "node:crypto";
import { fileTitle } from "@/lib/studio/format";
import { UpstreamError } from "@/lib/ai/errors";
import { getAi } from "@/lib/ai/ai";
import { INGEST_COPY, ingestDetail } from "@/lib/copy/ingest";
import { getStore, type Store } from "@/lib/db/store";
import { ws } from "@/lib/db/paths";
import {
  IngestJob,
  StepName,
  type Kb,
  type Section,
  type Source,
  type SourceVersion,
} from "@/lib/domain/schemas";
import { audit, AUDIT_ACTIONS } from "@/lib/governance/audit";
import { getGuard } from "@/lib/guardrails/guard";
import { DIAGNOSE_SYSTEM, DiagnosisSchema, diagnoseUser } from "@/lib/prompts/extract";
import { putOriginal } from "@/lib/storage/blobStore";
import { AiCapError } from "@/lib/workspace/usage";
import { runChecksForSource } from "@/lib/checks";
import { extractUnits } from "./extractUnits";
import { splitSections } from "./sections";
import { countWords, extractText, fileType, IngestStop, type FileInput } from "./textExtract";

export { IngestStop } from "./textExtract";

export const STEP_NAMES = StepName.options;

export type ExtractUnitsArgs = {
  wsId: string;
  actorId: string;
  kb: Kb;
  jobId: string;
  sourceId: string;
  version: number;
  /** De identified text and its sections. Original text never reaches a hook. */
  text: string;
  sections: Section[];
};
export type ExtractUnitsResult = {
  count: number;
  byType: Record<string, number>;
  unitIds: string[];
  /** When set, the step shows a warning with this text, for example "No units found". */
  warning?: string;
  /** Candidates dropped before saving, with the reason, for the readiness checks to reference. */
  rejected?: { title: string; type: string; reason: string; missing: string[] }[];
  /**
   * When set and nothing was extracted on purpose (a new version handled by drift, spec 7.13), the step passes
   * with this text instead of warning "No units found".
   */
  note?: string;
};
export type RunChecksArgs = { wsId: string; sourceId: string; version: number; unitIds: string[] };
export type RunChecksResult = { fails: number; warns: number; detail?: string };

/**
 * Task 7 provides extractUnits and Task 8 provides runChecksForSource. extractUnits must save nothing
 * unless it succeeds. The pipeline deletes the units a previous attempt reported before calling it again.
 */
export type IngestHooks = {
  extractUnits?: (a: ExtractUnitsArgs) => Promise<ExtractUnitsResult>;
  runChecksForSource?: (a: RunChecksArgs) => Promise<RunChecksResult>;
};

const stubHooks: Required<IngestHooks> = {
  extractUnits,
  runChecksForSource,
};
let defaultHooks: Required<IngestHooks> = stubHooks;

/** Wires the real hooks in. Pass undefined to restore the stubs. */
export function setIngestHooks(hooks: IngestHooks | undefined): void {
  defaultHooks = { ...stubHooks, ...hooks };
}

export type IngestContext = {
  wsId: string;
  actorId: string;
  actorRole?: string;
  kb: Kb;
  sourceOfRecord?: string;
  file: FileInput;
  jobId: string;
  /** The source this file belongs to, when the caller has decided (a new version, or a fresh id after removal). */
  sourceId?: string;
  /** Steps before this one keep their saved result. */
  resumeFrom?: StepName;
  /** Admin override of a security stop. Use with resumeFrom "phi_scrub". */
  overrideReason?: string;
  /** Checked between steps only, so a step in flight always finishes. */
  signal?: AbortSignal;
  hooks?: IngestHooks;
};

/** The persisted job: the public snapshot plus what a resume needs. Holds no document text. */
export type JobDoc = IngestJob & {
  kb: Kb;
  actorId: string;
  sourceOfRecord: string;
  rawHash: string;
  version: number | null;
  gcsUri: string | null;
  unitIds: string[];
  /** True when the run ended before finishing and can be resumed. */
  interrupted: boolean;
  /** "security" when the security screen found a problem, so an admin may override. Never set for a failed screen. */
  stopReason: "security" | "step" | null;
  createdAt: string;
  updatedAt: string;
};

export function publicJob(doc: JobDoc): IngestJob {
  return {
    id: doc.id,
    fileName: doc.fileName,
    ...(doc.sourceId ? { sourceId: doc.sourceId } : {}),
    steps: doc.steps.map((s) => ({ name: s.name, status: s.status, ...(s.detail ? { detail: s.detail } : {}) })),
    status: doc.status,
  };
}

export async function loadJob(wsId: string, jobId: string, store: Store = getStore()): Promise<JobDoc | null> {
  return store.get<JobDoc>(ws(wsId).ingestJob(jobId));
}

const CONTENT_TYPES: Record<string, string> = {
  txt: "text/plain",
  md: "text/markdown",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pdf: "application/pdf",
};

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function slugify(fileName: string): string {
  const base = fileName.replace(/\.[^.]+$/, "");
  return (
    base
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "source"
  );
}

const blankJob = (ctx: IngestContext, rawHash: string, now: string): JobDoc => ({
  id: ctx.jobId,
  fileName: ctx.file.name,
  steps: STEP_NAMES.map((name) => ({ name, status: "pending" as const })),
  status: "pending",
  kb: ctx.kb,
  actorId: ctx.actorId,
  sourceOfRecord: ctx.sourceOfRecord ?? "",
  rawHash,
  version: null,
  gcsUri: null,
  unitIds: [],
  interrupted: false,
  stopReason: null,
  createdAt: now,
  updatedAt: now,
});

type StepResult = { status: "passed" | "warning"; detail: string };

/**
 * Runs the ten ingest steps for one file, saving the job after every change and emitting a snapshot each
 * time. Safe to run again with `resumeFrom`: earlier steps keep their saved results and later steps redo
 * their work without leaving duplicates.
 */
export async function runIngest(ctx: IngestContext, emit: (job: IngestJob) => void): Promise<IngestJob> {
  const store = getStore();
  const { wsId } = ctx;
  const hooks = { ...defaultHooks, ...ctx.hooks };
  const rawHash = createHash("sha256").update(ctx.file.bytes).digest("hex");
  const now = () => new Date().toISOString();

  const saved = ctx.resumeFrom ? await loadJob(wsId, ctx.jobId, store) : null;
  const startIdx = saved && ctx.resumeFrom ? STEP_NAMES.indexOf(ctx.resumeFrom) : 0;
  const doc: JobDoc = saved ?? blankJob(ctx, rawHash, now());
  doc.interrupted = false;
  doc.stopReason = null;
  for (let i = startIdx; i < STEP_NAMES.length; i++) doc.steps[i] = { name: STEP_NAMES[i], status: "pending" };
  const idx = (name: StepName) => STEP_NAMES.indexOf(name);

  const save = async (status: IngestJob["status"] = doc.status) => {
    doc.status = status;
    doc.updatedAt = now();
    await store.set(ws(wsId).ingestJob(doc.id), doc);
    emit(publicJob(doc));
  };
  const setStep = (name: StepName, status: IngestJob["status"], detail?: string) => {
    doc.steps[idx(name)] = { name, status, ...(detail ? { detail } : {}) };
  };

  const auditBase = {
    actorId: ctx.actorId,
    actorRole: ctx.actorRole ?? "unknown",
    targetType: "ingestJob",
    targetId: doc.id,
  };

  if (ctx.overrideReason) {
    setStep("security_screen", "warning", INGEST_COPY.overridden);
    await audit(wsId, {
      ...auditBase,
      action: AUDIT_ACTIONS.ingest_override,
      before: { step: "security_screen", status: "stopped" },
      after: { reason: ctx.overrideReason, fileName: doc.fileName },
    });
  } else if (!saved) {
    await audit(wsId, {
      ...auditBase,
      action: AUDIT_ACTIONS.ingest_started,
      before: null,
      after: { fileName: doc.fileName, kb: ctx.kb },
    });
  }

  // State rebuilt on demand so a resumed run needs nothing from the steps it skips.
  let extracted: { text: string; pages: number } | undefined;
  const getRaw = async () => (extracted ??= await extractText(ctx.file));
  let scrubbed: string | undefined;
  let sections: Section[] | undefined;
  const sourceId = () => doc.sourceId!;
  const version = () => doc.version!;
  const versionPath = () => ws(wsId).sourceVersion(sourceId(), version());
  const getVersion = async () => {
    const v = await store.get<SourceVersion>(versionPath());
    if (!v) throw new UpstreamError("The saved source version is missing.");
    return v;
  };
  const getScrubbed = async () => (scrubbed ??= (await getVersion()).scrubbedText);
  const getSections = async () => (sections ??= (await getVersion()).sections);

  /**
   * Sets the source's status in a transaction, never over a removal: a document removed while this ingest ran
   * stays removed. Returns false when the source was removed.
   */
  const setSourceStatus = async (status: Source["status"]): Promise<boolean> => {
    if (!doc.sourceId) return true;
    const path = ws(wsId).source(doc.sourceId);
    return store.runTransaction(async (tx) => {
      const cur = await tx.get<Source>(path);
      if (!cur || cur.status === "retired") return false;
      tx.update(path, { status, updatedAt: now() });
      return true;
    });
  };
  const isRemoved = async () => {
    if (!doc.sourceId) return false;
    return (await store.get<Source>(ws(wsId).source(doc.sourceId)))?.status === "retired";
  };
  /** Retires pieces this run created for a document that was removed meanwhile, so it cannot come back. */
  const retireOwnUnits = async () => {
    for (const id of doc.unitIds) await store.update(ws(wsId).unit(id), { status: "retired", retrievable: false, updatedAt: now() });
  };

  const steps: Record<StepName, () => Promise<StepResult>> = {
    received: async () => {
      const type = fileType(ctx.file.name);
      return {
        status: "passed",
        detail: ingestDetail.received(type ? type.toUpperCase() : "Unknown", formatSize(ctx.file.bytes.byteLength)),
      };
    },

    text_extracted: async () => {
      const { text, pages } = await getRaw();
      return { status: "passed", detail: ingestDetail.extracted(pages, countWords(text)) };
    },

    duplicate_file: async () => {
      const id = doc.sourceId ?? ctx.sourceId ?? slugify(ctx.file.name);
      const existing = await store.get<Source>(ws(wsId).source(id));
      const v = doc.version ?? (existing?.currentVersion ?? 0) + 1;
      for (const s of await store.list<Source>(ws(wsId).sources())) {
        // A removed document's files may be uploaded again as a fresh document.
        if (s.status === "retired" && s.id !== id) continue;
        const hits = await store.list<SourceVersion>(
          ws(wsId).sourceVersions(s.id),
          [["rawHash", "==", rawHash]],
          undefined,
          2,
        );
        if (hits.some((h) => !(s.id === id && h.id === String(v)))) throw new IngestStop(INGEST_COPY.duplicate);
      }
      // The version number is reserved in a transaction, so an upload and an Apply document change (or two
      // uploads) can never take the same number. A resumed job keeps the version it reserved.
      const reserved =
        doc.version ??
        (await store.runTransaction(async (tx) => {
          const src = await tx.get<Source>(ws(wsId).source(id));
          if (src?.status === "retired") throw new IngestStop(INGEST_COPY.sourceRemoved);
          let n = Math.max(v, (src?.currentVersion ?? 0) + 1);
          while (await tx.get(ws(wsId).sourceVersion(id, n))) n++;
          const placeholder: SourceVersion = {
            gcsUri: "",
            rawHash,
            scrubbedText: "",
            phiFindings: [],
            sections: [],
            ingestedAt: now(),
            ingestedBy: ctx.actorId,
          };
          tx.set(ws(wsId).sourceVersion(id, n), placeholder);
          return n;
        }));
      doc.sourceId = id;
      doc.version = reserved;
      doc.gcsUri = await putOriginal(
        wsId,
        id,
        reserved,
        ctx.file.bytes,
        CONTENT_TYPES[fileType(ctx.file.name) ?? "txt"] ?? "application/octet-stream",
      );
      const at = now();
      if (existing) {
        await store.update(ws(wsId).source(id), {
          status: "ingesting",
          updatedAt: at,
          ...(ctx.sourceOfRecord ? { sourceOfRecord: { system: "Upload", reference: ctx.sourceOfRecord } } : {}),
        });
      } else {
        const source: Source = {
          title: fileTitle(ctx.file.name),
          kb: ctx.kb,
          ownerId: ctx.actorId,
          sourceOfRecord: { system: "Upload", reference: ctx.sourceOfRecord ?? "" },
          currentVersion: 0,
          status: "ingesting",
          diagnosis: { docType: "Not yet diagnosed", quality: "fair", issues: [], language: "en" },
          createdAt: at,
          updatedAt: at,
        };
        await store.set(ws(wsId).source(id), source);
      }
      return { status: "passed", detail: ingestDetail.newFile };
    },

    security_screen: async () => {
      const { text } = await getRaw();
      const res = await getGuard().screenDocument(text, wsId);
      if (res.blocked) {
        const first = res.findings[0];
        // The excerpt comes from the original text, so mask it before it is saved.
        const safe = first ? (await getGuard().deidentify(first.excerpt, wsId)).text.replace(/\s+/g, " ").trim() : "";
        throw new IngestStop(`${INGEST_COPY.injection}${safe ? ` Found: "${safe}"` : ""}`);
      }
      return { status: "passed", detail: ingestDetail.screenPassed };
    },

    phi_scrub: async () => {
      const { text } = await getRaw();
      const res = await getGuard().deidentify(text, wsId);
      scrubbed = res.text;
      const record: SourceVersion = {
        gcsUri: doc.gcsUri ?? "",
        rawHash,
        scrubbedText: res.text,
        phiFindings: res.findings,
        sections: [],
        ingestedAt: now(),
        ingestedBy: ctx.actorId,
      };
      await store.set(versionPath(), record);
      await store.update(ws(wsId).source(sourceId()), { currentVersion: version(), updatedAt: now() });
      return { status: "passed", detail: ingestDetail.scrubbed(res.findings.reduce((n, f) => n + f.count, 0)) };
    },

    diagnosis: async () => {
      const text = await getScrubbed();
      const { data } = await getAi().generate({
        system: DIAGNOSE_SYSTEM,
        user: diagnoseUser(text),
        schema: DiagnosisSchema,
        temperature: 0,
        wsId,
      });
      await store.update(ws(wsId).source(sourceId()), { diagnosis: data, updatedAt: now() });
      return {
        status: data.quality === "poor" ? "warning" : "passed",
        detail: ingestDetail.diagnosis(data.docType, data.quality, data.issues.length),
      };
    },

    sections: async () => {
      const found = splitSections(await getScrubbed());
      sections = found;
      await store.update(versionPath(), { sections: found });
      return { status: "passed", detail: ingestDetail.sections(found.length) };
    },

    units_extracted: async () => {
      // A repeat run replaces what an earlier attempt saved, so units are never duplicated.
      for (const id of doc.unitIds) await store.deleteCollectionTree(ws(wsId).unit(id));
      doc.unitIds = [];
      const r = await hooks.extractUnits({
        wsId,
        actorId: ctx.actorId,
        kb: ctx.kb,
        jobId: doc.id,
        sourceId: sourceId(),
        version: version(),
        text: await getScrubbed(),
        sections: await getSections(),
      });
      doc.unitIds = r.unitIds;
      if (r.count === 0 && r.note && !r.warning) return { status: "passed", detail: r.note };
      if (r.count === 0) return { status: "warning", detail: r.warning ?? INGEST_COPY.noUnits };
      const parts = Object.entries(r.byType)
        .map(([type, n]) => `${n} ${type}${n === 1 ? "" : "s"}`)
        .join(", ");
      return { status: r.warning ? "warning" : "passed", detail: r.warning ?? ingestDetail.units(r.count, parts) };
    },

    readiness_checks: async () => {
      const r = await hooks.runChecksForSource({
        wsId,
        sourceId: sourceId(),
        version: version(),
        unitIds: doc.unitIds,
      });
      return {
        status: r.fails || r.warns ? "warning" : "passed",
        detail: r.detail ?? ingestDetail.checks(r.fails, r.warns),
      };
    },

    result: async () => {
      const warn = doc.steps.some((s) => s.status === "warning");
      if (!(await setSourceStatus(warn ? "needs_attention" : "ready"))) {
        await retireOwnUnits();
        throw new IngestStop(INGEST_COPY.sourceRemoved);
      }
      await audit(wsId, {
        ...auditBase,
        action: AUDIT_ACTIONS.ingest_completed,
        before: null,
        after: { fileName: doc.fileName, sourceId: sourceId(), version: version(), status: warn ? "warning" : "passed" },
      });
      return { status: warn ? "warning" : "passed", detail: warn ? INGEST_COPY.resultWarning : INGEST_COPY.resultPassed };
    },
  };

  const stopAt = async (name: StepName, reason: string) => {
    doc.stopReason = name === "security_screen" ? "security" : "step";
    setStep(name, "stopped", reason);
    setStep("result", "stopped", `${INGEST_COPY.resultStopped}. ${reason}`);
    // Once the source exists, a stop at the security screen or later leaves it needing attention.
    if (idx(name) >= idx("security_screen")) await setSourceStatus("needs_attention");
    await audit(wsId, {
      ...auditBase,
      action: AUDIT_ACTIONS.ingest_stopped,
      before: null,
      after: { step: name, reason, fileName: doc.fileName },
    });
    await save("stopped");
  };

  await save("running");
  for (let i = startIdx; i < STEP_NAMES.length; i++) {
    const name = STEP_NAMES[i];
    if (ctx.signal?.aborted) {
      doc.interrupted = true;
      await save("pending");
      return publicJob(doc);
    }
    setStep(name, "running");
    await save("running");
    try {
      // A document removed while this ingest ran (or before a resume) is never brought back.
      if (i > idx("duplicate_file") && (await isRemoved())) {
        await retireOwnUnits();
        throw new IngestStop(INGEST_COPY.sourceRemoved);
      }
      const r = await steps[name]();
      if (name === "units_extracted" && (await isRemoved())) {
        await retireOwnUnits();
        throw new IngestStop(INGEST_COPY.sourceRemoved);
      }
      setStep(name, r.status, r.detail);
      await save(name === "result" ? r.status : "running");
    } catch (e) {
      if (e instanceof IngestStop) {
        await stopAt(name, e.message);
      } else if (e instanceof AiCapError) {
        setStep(name, "pending", INGEST_COPY.paused);
        doc.interrupted = true;
        await save("pending");
      } else {
        const upstream = e instanceof UpstreamError;
        if (!upstream) console.error("Ingest step failed", name, e instanceof Error ? e.name : "error");
        setStep(name, "stopped", upstream ? INGEST_COPY.upstream : INGEST_COPY.failed);
        doc.interrupted = true;
        await save("stopped");
      }
      return publicJob(doc);
    }
  }
  return publicJob(doc);
}

/** True when the job belongs to a document that was removed: resume and override refuse it. */
export async function jobSourceRemoved(wsId: string, job: Pick<IngestJob, "sourceId">): Promise<boolean> {
  if (!job.sourceId) return false;
  return (await getStore().get<Source>(ws(wsId).source(job.sourceId)))?.status === "retired";
}
