"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { RotateCw, X } from "lucide-react";
import { ICON_INLINE } from "@/components/shell/icons";
import { StatusPill, type StatusTone } from "@/components/status/StatusPill";
import { Button } from "@/components/ui/button";
import { INGEST_COPY } from "@/lib/copy/ingest";
import { INGEST_SCREEN, KB_LABELS, STUDIO_COMMON } from "@/lib/copy/studio";
import type { IngestJob, Kb } from "@/lib/domain/schemas";
import { ndjsonParser, triageFiles, type SkipReason } from "@/lib/studio/files";
import { dropBatch, endBatch, failBatch, hasOrphans, isFinal, reconcileJobs, retryBatch, type JobView, type ServerJob } from "@/lib/studio/ingestJobs";
import { fileTitle } from "@/lib/studio/format";
import { DropZone } from "./DropZone";
import { Field, FieldError, describedBy, inputClass, selectClass, textareaClass } from "./fields";
import { Notice, ShowcaseNote } from "./Notice";
import { Panel, EmptyState } from "./Panel";
import { StepList, type CheckCounts } from "./StepList";

const STEP_NAMES: IngestJob["steps"][number]["name"][] = [
  "received",
  "text_extracted",
  "duplicate_file",
  "security_screen",
  "phi_scrub",
  "diagnosis",
  "sections",
  "units_extracted",
  "readiness_checks",
  "result",
];
const SAMPLE_KEYS = ["rx", "refill", "scripts", "vendorFaq"] as const;
type SampleKey = (typeof SAMPLE_KEYS)[number];
const POLL_MS = 2000;

export type { JobView } from "@/lib/studio/ingestJobs";

const isPlaceholder = (j: JobView) => Boolean(j.queued || j.notStarted || j.orphan || j.sendFailed);

function placeholder(fileName: string, batch: string, i: number): JobView {
  return {
    key: `${batch}:${i}`,
    id: "",
    fileName,
    steps: STEP_NAMES.map((name) => ({ name, status: "pending" })),
    status: "pending",
    queued: true,
    batch,
  };
}

async function errorText(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
  return typeof body?.error === "string" ? body.error : STUDIO_COMMON.requestFailed;
}

type IngestScreenProps = {
  initialJobs: JobView[];
  readOnly: boolean;
  canOverride: boolean;
};

export function IngestScreen({ initialJobs, readOnly, canOverride }: IngestScreenProps) {
  const [jobs, setJobs] = useState<JobView[]>(initialJobs);
  const [kb, setKb] = useState<Kb>("pharmacy");
  const [sor, setSor] = useState("");
  const [skipped, setSkipped] = useState<{ name: string; reason: SkipReason }[]>([]);
  const [folderNote, setFolderNote] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lostLive, setLostLive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [readiness, setReadiness] = useState<Record<string, CheckCounts>>({});
  const streams = useRef(0);
  // How to send each batch again after a request that got no response.
  const batchRequests = useRef(new Map<string, () => Promise<Response>>());
  const fetchedReadiness = useRef(new Set<string>());
  const kbId = useId();
  const sorId = useId();

  /** Applies one snapshot: updates the job with that id, or fills the first queued placeholder for the file. */
  const apply = useCallback((snap: IngestJob, batch?: string) => {
    setJobs((prev) => {
      const byId = prev.findIndex((j) => j.id === snap.id);
      if (byId >= 0) {
        const next = [...prev];
        next[byId] = { ...next[byId], ...snap, queued: false, notStarted: false, orphan: false, resumable: false };
        return next;
      }
      const slot = prev.findIndex((j) => j.queued && j.batch === batch && j.fileName === snap.fileName);
      if (slot >= 0) {
        const next = [...prev];
        next[slot] = { ...next[slot], ...snap, queued: false, orphan: false };
        return next;
      }
      return [{ ...snap, key: snap.id }, ...prev];
    });
  }, []);

  /** Re-reads recent jobs from the server and merges them, binding files the dropped stream never reported. */
  const reconcile = useCallback(async () => {
    const res = await fetch("/api/internal/ingest").catch(() => null);
    if (!res?.ok) return;
    const data = (await res.json().catch(() => null)) as { jobs?: ServerJob[] } | null;
    if (data?.jobs) setJobs((prev) => reconcileJobs(prev, data.jobs!));
  }, []);

  /** Reads an NDJSON response of job snapshots until it ends. Returns false when the connection dropped. */
  const consume = useCallback(
    async (res: Response, batch?: string): Promise<boolean> => {
      if (!res.body) return false;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      const parser = ndjsonParser<IngestJob | { error: string }>();
      const handle = (values: (IngestJob | { error: string })[]) => {
        for (const v of values) {
          if ("error" in v) setError(v.error);
          else apply(v, batch);
        }
      };
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          handle(parser.push(decoder.decode(value, { stream: true })));
        }
        handle(parser.flush());
        return true;
      } catch {
        return false;
      }
    },
    [apply],
  );

  const run = useCallback(
    async (request: () => Promise<Response>, batch?: string, cards = false) => {
      setError(null);
      setBusy(true);
      streams.current += 1;
      let ok = false;
      let dropped = false;
      let res: Response;
      try {
        res = await request();
      } catch {
        // No response at all: the files can be sent again from their cards.
        streams.current -= 1;
        setBusy(false);
        if (batch && cards) setJobs((prev) => failBatch(prev, batch));
        else setError(INGEST_SCREEN.sendFailedHelp);
        return false;
      }
      try {
        if (!res.ok) {
          setError(await errorText(res));
        } else {
          ok = await consume(res, batch);
          dropped = !ok;
        }
      } catch {
        dropped = true;
      } finally {
        streams.current -= 1;
        setBusy(false);
        if (dropped) {
          setLostLive(true);
          // The server keeps working after a dropped connection, so queued files are watched, not given up.
          if (batch) setJobs((prev) => dropBatch(prev, batch));
          void reconcile();
        } else {
          if (ok) setLostLive(false);
          // The stream ended normally, so files it never reached were not started.
          if (batch) setJobs((prev) => endBatch(prev, batch));
        }
      }
      return ok;
    },
    [consume, reconcile],
  );

  const uploadFiles = (files: File[]) => {
    setFolderNote(false);
    const { accepted, skipped: skip } = triageFiles(files);
    setSkipped(skip.map((s) => ({ name: s.file.name, reason: s.reason })));
    if (accepted.length === 0) return;
    const batch = `b${Date.now()}`;
    setJobs((prev) => [...accepted.map((f, i) => placeholder(f.name, batch, i)), ...prev]);
    const form = new FormData();
    for (const f of accepted) form.append("files", f, f.name);
    form.append("kb", kb);
    form.append("sourceOfRecord", sor.trim());
    const send = () => fetch("/api/internal/ingest", { method: "POST", body: form });
    batchRequests.current.set(batch, send);
    void run(send, batch, true);
  };

  const ingestSample = (key: SampleKey) => {
    setFolderNote(false);
    setSkipped([]);
    const batch = `s${Date.now()}`;
    const reference = sor.trim() || INGEST_SCREEN.samples[key].reference;
    const send = () =>
      fetch("/api/internal/ingest", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sample: key, sourceOfRecord: reference }),
      });
    batchRequests.current.set(batch, send);
    void run(send, batch);
  };

  const retry = (batch: string | undefined) => {
    const send = batch ? batchRequests.current.get(batch) : undefined;
    if (!batch || !send) return;
    setJobs((prev) => retryBatch(prev, batch));
    void run(send, batch, true);
  };

  const resume = (job: JobView) =>
    run(() => fetch(`/api/internal/ingest/${encodeURIComponent(job.id)}/resume`, { method: "POST" }));

  const override = (job: JobView, reason: string) =>
    run(() =>
      fetch(`/api/internal/ingest/${encodeURIComponent(job.id)}/override`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reason }),
      }),
    );

  // Persisted state fallback: poll unfinished jobs whenever no live stream is open.
  useEffect(() => {
    const timer = window.setInterval(async () => {
      if (streams.current > 0) return;
      if (hasOrphans(jobs)) {
        await reconcile();
        return;
      }
      const open = jobs.filter((j) => j.id && !isPlaceholder(j) && !isFinal(j) && !j.resumable);
      for (const j of open) {
        const res = await fetch(`/api/internal/ingest/${encodeURIComponent(j.id)}`).catch(() => null);
        if (!res?.ok) continue;
        const snap = (await res.json()) as IngestJob & { resumable?: boolean };
        setJobs((prev) => prev.map((p) => (p.id === snap.id ? { ...p, ...snap } : p)));
      }
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [jobs, reconcile]);

  // Once a job's checks have run, load the per check counts for its seven sub steps.
  useEffect(() => {
    for (const j of jobs) {
      const checks = j.steps.find((s) => s.name === "readiness_checks");
      if (!j.sourceId || !isFinal(j) || !checks || (checks.status !== "passed" && checks.status !== "warning")) continue;
      if (fetchedReadiness.current.has(j.id)) continue;
      fetchedReadiness.current.add(j.id);
      void fetch(`/api/internal/sources/${encodeURIComponent(j.sourceId)}/readiness`)
        .then((res) => (res.ok ? (res.json() as Promise<{ byCheck: CheckCounts }>) : null))
        .then((data) => {
          if (data) setReadiness((prev) => ({ ...prev, [j.id]: data.byCheck }));
        })
        .catch(() => fetchedReadiness.current.delete(j.id));
    }
  }, [jobs]);

  const disabled = readOnly || busy;
  // The paused notice applies only while a dropped stream left files to follow; a new live stream replaces it.
  const followingDrop =
    lostLive && !busy && jobs.some((j) => j.orphan || (j.id && !isFinal(j) && !j.resumable && !j.notStarted));

  return (
    <div className="flex flex-col gap-6">
      {readOnly ? <ShowcaseNote /> : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id={kbId} label={INGEST_SCREEN.kbLabel}>
          <select
            id={kbId}
            value={kb}
            disabled={disabled}
            onChange={(e) => setKb(e.target.value as Kb)}
            className={selectClass}
          >
            {(Object.keys(KB_LABELS) as Kb[]).map((k) => (
              <option key={k} value={k}>
                {KB_LABELS[k]}
              </option>
            ))}
          </select>
        </Field>
        <Field id={sorId} label={INGEST_SCREEN.sorLabel} help={INGEST_SCREEN.sorHelp}>
          <input
            id={sorId}
            type="text"
            value={sor}
            maxLength={300}
            disabled={disabled}
            placeholder={INGEST_SCREEN.sorPlaceholder}
            aria-describedby={describedBy(sorId, { help: true })}
            onChange={(e) => setSor(e.target.value)}
            className={inputClass}
          />
        </Field>
      </div>

      <DropZone
        disabled={disabled}
        onFiles={uploadFiles}
        onFolder={() => {
          setSkipped([]);
          setFolderNote(true);
        }}
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-dense text-ink-secondary">{INGEST_SCREEN.samplesLabel}</span>
          {SAMPLE_KEYS.map((key) => (
            <Button
              key={key}
              variant="secondary"
              size="sm"
              disabled={disabled}
              data-testid={`sample-${key}`}
              onClick={() => ingestSample(key)}
            >
              {INGEST_SCREEN.samples[key].label}
            </Button>
          ))}
        </div>
      </DropZone>

      {folderNote ? (
        <Notice>
          <span data-testid="folder-note">{INGEST_SCREEN.folderTooltip}</span>
        </Notice>
      ) : null}
      {skipped.length ? (
        <div role="status" data-testid="skipped-files" className="flex items-start justify-between gap-3 rounded-md bg-canvas px-3 py-2">
          <div className="min-w-0">
            <p className="text-body font-semibold text-ink">{INGEST_SCREEN.skippedTitle}</p>
            <ul className="mt-1 flex flex-col gap-0.5">
              {skipped.map((s, i) => (
                <li key={`${s.name}${i}`} className="text-dense text-ink-secondary">
                  <span className="font-semibold text-ink">{s.name}</span>: {INGEST_SCREEN.skipped[s.reason]}
                </li>
              ))}
            </ul>
          </div>
          <Button variant="ghost" size="icon-sm" aria-label={INGEST_SCREEN.dismiss} onClick={() => setSkipped([])}>
            <X {...ICON_INLINE} />
          </Button>
        </div>
      ) : null}
      {error ? <Notice tone="danger">{error}</Notice> : null}
      {followingDrop ? <Notice>{INGEST_SCREEN.connectionLost}</Notice> : null}

      <Panel title={INGEST_SCREEN.queueTitle} bodyClassName="p-0">
        {jobs.length === 0 ? (
          <div className="p-4">
            <EmptyState text={INGEST_SCREEN.queueEmpty} />
          </div>
        ) : (
          <ul className="divide-y divide-line">
            {jobs.map((job) => (
              <li key={job.key}>
                <JobCard
                  job={job}
                  readiness={readiness[job.id] ?? null}
                  readOnly={readOnly}
                  busy={busy}
                  canOverride={canOverride}
                  onResume={() => void resume(job)}
                  onRetry={() => retry(job.batch)}
                  onOverride={(reason) => override(job, reason)}
                />
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}

const FILE_TONES: Record<IngestJob["status"], StatusTone> = {
  pending: "draft",
  running: "info",
  passed: "success",
  warning: "warning",
  stopped: "danger",
};

type JobCardProps = {
  job: JobView;
  readiness: CheckCounts | null;
  readOnly: boolean;
  busy: boolean;
  canOverride: boolean;
  onResume: () => void;
  onRetry: () => void;
  onOverride: (reason: string) => Promise<boolean>;
};

function JobCard({ job, readiness, readOnly, busy, canOverride, onResume, onRetry, onOverride }: JobCardProps) {
  const stopped = job.steps.find((s) => s.status === "stopped" && s.name !== "result");
  const security = stopped?.name === "security_screen" && !job.resumable;
  const label = job.sendFailed
    ? INGEST_SCREEN.sendFailed
    : job.notStarted
      ? INGEST_SCREEN.notStarted
      : job.queued
        ? INGEST_SCREEN.queued
        : INGEST_SCREEN.fileStatus[job.status];
  const tone: StatusTone = job.sendFailed ? "warning" : job.notStarted || job.queued ? "draft" : FILE_TONES[job.status];
  const title = fileTitle(job.fileName);
  const sourceHref = job.sourceId ? `/studio/sources/${encodeURIComponent(job.sourceId)}` : undefined;

  let nextAction = null;
  if (security) {
    nextAction = canOverride ? (
      <div className="flex flex-col gap-2">
        <p>{INGEST_SCREEN.securityNextAdmin}</p>
        {!readOnly ? <OverrideForm disabled={busy} onSubmit={onOverride} /> : null}
      </div>
    ) : (
      <p>{INGEST_SCREEN.securityNextAuthor}</p>
    );
  } else if (stopped && !job.resumable) {
    nextAction = (
      <p>
        {stopped.detail === INGEST_COPY.scanned
          ? INGEST_SCREEN.scannedNext
          : stopped.detail === INGEST_COPY.duplicate
            ? INGEST_SCREEN.duplicateNext
            : INGEST_SCREEN.stoppedNext}
      </p>
    );
  }

  return (
    <article
      data-testid="ingest-job"
      data-file={job.fileName}
      data-status={job.sendFailed ? "send_failed" : job.notStarted ? "not_started" : job.queued ? "queued" : job.status}
      aria-label={title}
      className="flex flex-col gap-3 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="min-w-0 truncate text-body font-semibold text-ink" title={title}>
          {title}
        </h3>
        <div className="flex items-center gap-2">
          {sourceHref && isFinal(job) ? (
            <Link href={sourceHref} className="rounded-sm text-dense font-semibold text-brand-700 hover:text-brand-800 hover:underline">
              {INGEST_SCREEN.viewSource}
            </Link>
          ) : null}
          <StatusPill tone={tone} label={label} />
        </div>
      </div>
      {job.sendFailed ? (
        <div role="status" className="flex flex-wrap items-center gap-3 rounded-md bg-canvas px-3 py-2">
          <p className="flex-1 text-dense text-ink-secondary">{INGEST_SCREEN.sendFailedHelp}</p>
          <Button variant="secondary" size="sm" disabled={readOnly || busy} onClick={onRetry}>
            <RotateCw {...ICON_INLINE} />
            {INGEST_SCREEN.retry}
          </Button>
        </div>
      ) : null}
      {job.notStarted || job.sendFailed ? null : (
        <StepList steps={job.steps} readiness={readiness} sourceHref={sourceHref} nextAction={nextAction} />
      )}
      {job.resumable ? (
        <div className="flex flex-wrap items-center gap-3 rounded-md bg-canvas px-3 py-2">
          <p className="flex-1 text-dense text-ink-secondary">{INGEST_SCREEN.resumeHelp}</p>
          <Button variant="secondary" size="sm" disabled={readOnly || busy} onClick={onResume}>
            <RotateCw {...ICON_INLINE} />
            {INGEST_SCREEN.resume}
          </Button>
        </div>
      ) : null}
    </article>
  );
}

function OverrideForm({ disabled, onSubmit }: { disabled: boolean; onSubmit: (reason: string) => Promise<boolean> }) {
  const [reason, setReason] = useState("");
  const [missing, setMissing] = useState(false);
  const id = useId();
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!reason.trim()) {
          setMissing(true);
          return;
        }
        setMissing(false);
        void onSubmit(reason.trim());
      }}
    >
      <label htmlFor={id} className="text-dense font-semibold text-ink">
        {INGEST_SCREEN.overrideLabel}
      </label>
      <textarea
        id={id}
        value={reason}
        maxLength={500}
        rows={2}
        disabled={disabled}
        aria-invalid={missing || undefined}
        aria-describedby={`${id}-help${missing ? ` ${id}-error` : ""}`}
        onChange={(e) => setReason(e.target.value)}
        className={`${textareaClass} min-h-16`}
      />
      <p id={`${id}-help`} className="text-caption text-ink-muted">
        {INGEST_SCREEN.overrideHelp}
      </p>
      {missing ? <FieldError id={`${id}-error`}>{INGEST_SCREEN.overrideRequired}</FieldError> : null}
      <div>
        <Button type="submit" variant="secondary" size="sm" disabled={disabled}>
          {INGEST_SCREEN.overrideSubmit}
        </Button>
      </div>
    </form>
  );
}
