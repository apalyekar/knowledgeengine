"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { DRIFT_SCREEN } from "@/lib/copy/drift";
import { LANGUAGE_LABELS, STUDIO_COMMON } from "@/lib/copy/studio";
import type { DocumentChangePreview } from "@/lib/drift/preview";
import { Notice } from "./Notice";
import { SourceDiff } from "./SourceDiff";

type Result = { tone: "success" | "danger"; text: string; alertId?: string } | null;

/**
 * Spec 7.13 for one source (Author or Admin): "Preview changes" shows, read only, the changed sections and the
 * pieces that would be flagged, for a saved newer version; "Compare and draft updates" compares the version with
 * the pieces (ingesting the sample's next version first) and drafts updates. The button stays busy until the
 * change is ready to open. Nothing goes live: drafted updates go through approval.
 */
export function SimulateDrift({
  sourceId,
  sourceTitle,
  disabled,
  canPreview = false,
}: {
  sourceId: string;
  sourceTitle: string;
  disabled?: boolean;
  /** A saved newer version exists, so its changes can be previewed. */
  canPreview?: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result>(null);
  const [refreshing, startRefresh] = useTransition();
  const [preview, setPreview] = useState<DocumentChangePreview | null>(null);
  const [previewing, setPreviewing] = useState(false);

  const openPreview = async () => {
    setPreviewing(true);
    setResult(null);
    try {
      const res = await fetch(`/api/internal/drift/preview?sourceId=${encodeURIComponent(sourceId)}`, { cache: "no-store" });
      const data = (await res.json().catch(() => null)) as (DocumentChangePreview & { error?: string }) | null;
      if (!res.ok || !data || !Array.isArray(data.sections)) {
        setResult({ tone: "danger", text: typeof data?.error === "string" ? data.error : STUDIO_COMMON.requestFailed });
      } else {
        setPreview(data);
      }
    } catch {
      setResult({ tone: "danger", text: STUDIO_COMMON.requestFailed });
    } finally {
      setPreviewing(false);
    }
  };

  const run = async () => {
    setBusy(true);
    setResult(null);
    try {
      const res = await fetch("/api/internal/drift/simulate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sourceId }),
      });
      const data = (await res.json().catch(() => null)) as { alertId?: string; alreadyApplied?: boolean; error?: string } | null;
      if (!res.ok || !data?.alertId) {
        setResult({ tone: "danger", text: typeof data?.error === "string" ? data.error : STUDIO_COMMON.requestFailed });
      } else {
        setPreview(null);
        setResult({ tone: "success", text: data.alreadyApplied ? DRIFT_SCREEN.alreadyApplied : DRIFT_SCREEN.simulated, alertId: data.alertId });
        startRefresh(() => router.refresh());
      }
    } catch {
      setResult({ tone: "danger", text: STUDIO_COMMON.requestFailed });
    } finally {
      setBusy(false);
    }
  };

  const working = busy || refreshing;
  const compareButton = (id?: string) => (
    <Button onClick={run} disabled={disabled || working} aria-describedby={`simulate-${sourceId}-status`} data-testid={id}>
      {busy ? DRIFT_SCREEN.simulating : DRIFT_SCREEN.simulate}
      <span className="sr-only">: {sourceTitle}</span>
    </Button>
  );
  return (
    <div className="flex w-full flex-col items-start gap-3" data-testid="simulate-drift" data-source={sourceId}>
      <div className="flex flex-wrap gap-2">
        {canPreview ? (
          <Button
            variant="secondary"
            onClick={() => (preview ? setPreview(null) : void openPreview())}
            disabled={previewing || working}
            aria-expanded={preview !== null}
            aria-controls={`preview-${sourceId}`}
          >
            {previewing ? DRIFT_SCREEN.previewing : preview ? DRIFT_SCREEN.previewClose : DRIFT_SCREEN.preview}
            <span className="sr-only">: {sourceTitle}</span>
          </Button>
        ) : null}
        {preview ? null : compareButton()}
      </div>
      {preview ? (
        <section
          id={`preview-${sourceId}`}
          aria-label={DRIFT_SCREEN.previewTitle(preview.fromVersion, preview.toVersion)}
          data-testid="drift-preview"
          className="flex w-full flex-col gap-4 rounded-lg border border-line bg-surface p-4"
        >
          <div className="flex flex-col gap-1">
            <h3 className="text-body font-semibold text-ink">{DRIFT_SCREEN.previewTitle(preview.fromVersion, preview.toVersion)}</h3>
            <p className="text-dense text-ink-secondary">{DRIFT_SCREEN.previewNote}</p>
          </div>
          <div className="flex flex-col gap-2">
            <h4 className="text-dense font-semibold text-ink">{DRIFT_SCREEN.previewSections}</h4>
            <SourceDiff sections={preview.sections} fromVersion={preview.fromVersion} toVersion={preview.toVersion} />
          </div>
          <div className="flex flex-col gap-2">
            <h4 className="text-dense font-semibold text-ink">{DRIFT_SCREEN.previewPieces}</h4>
            {preview.pieces.length === 0 ? (
              <p className="text-dense text-ink-secondary">{DRIFT_SCREEN.previewNoPieces}</p>
            ) : (
              <ul className="flex flex-col divide-y divide-line" data-testid="drift-preview-pieces">
                {preview.pieces.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-baseline gap-x-3 py-1.5" data-testid="drift-preview-piece" data-unit={p.id}>
                    <span className="text-body text-ink">{p.title}</span>
                    <span className="text-dense text-ink-secondary">{LANGUAGE_LABELS[p.language]}</span>
                    <span className="text-dense text-ink-secondary">
                      {p.publishedVersion === null ? DRIFT_SCREEN.previewNotPublished : DRIFT_SCREEN.previewPublished(p.publishedVersion)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>{compareButton("preview-compare")}</div>
        </section>
      ) : null}
      <div id={`simulate-${sourceId}-status`} aria-live="polite" className="w-full">
        {busy ? <p className="text-dense text-ink-secondary">{DRIFT_SCREEN.simulating}</p> : null}
        {result ? (
          <Notice tone={result.tone}>
            <span>{result.text}</span>
            {result.alertId ? (
              <>
                {" "}
                <Link
                  href={`/studio/drift/${encodeURIComponent(result.alertId)}`}
                  className="rounded-sm font-semibold text-brand-800 underline underline-offset-2 hover:text-brand-700"
                >
                  {DRIFT_SCREEN.openChange}
                </Link>
              </>
            ) : null}
          </Notice>
        ) : null}
      </div>
    </div>
  );
}
