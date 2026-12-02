"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CloudOff, RotateCw } from "lucide-react";
import { ICON_INLINE } from "@/components/shell/icons";
import { Button } from "@/components/ui/button";
import { useHydrated } from "@/components/useHydrated";
import { OFFLINE_COPY } from "@/lib/copy/offline";
import { describedBy, Field, FieldError, textareaClass } from "./fields";
import { Notice } from "./Notice";
import { Panel } from "./Panel";
import { postJson } from "./postJson";

type OfflineControlProps = {
  unitId: string;
  offline: { by: string; reason: string } | null;
  /** The other language variant that goes offline and online with it, if any. */
  variantLanguage: string | null;
  /** The crisis safety script: the dialog explains what urgent answers use while it is offline. */
  safety: boolean;
  /** This piece serves but its variant is still offline (for example after a new version was published). */
  variantOffline?: string | null;
  readOnly: boolean;
  minReason: number;
};

/**
 * Take offline and Bring back online for the roles that hold the final approval stage on the piece's path (and
 * the Admin). Taking offline asks for a reason in a confirm dialog; the server enforces the role and the reason.
 */
export function OfflineControl({ unitId, offline: initial, variantLanguage, safety, variantOffline = null, readOnly, minReason }: OfflineControlProps) {
  // Shown at once after a change; the page refresh then brings the saved state (the parent remounts this on change).
  const [offline, setOffline] = useState(initial);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [refreshing, startRefresh] = useTransition();
  const router = useRouter();
  const ready = useHydrated();
  const titleId = useId();
  const bodyId = useId();
  const reasonId = useId();
  const short = reason.trim().length < minReason;
  const base = `/api/internal/units/${encodeURIComponent(unitId)}`;

  const takeOffline = async () => {
    if (short) {
      setDialogError(OFFLINE_COPY.reasonTooShort(minReason));
      return;
    }
    setBusy(true);
    setDialogError(null);
    const error = await postJson(`${base}/offline`, { reason: reason.trim() });
    setBusy(false);
    if (error) {
      setDialogError(error);
      return;
    }
    dialogRef.current?.close();
    setOffline({ by: OFFLINE_COPY.you, reason: reason.trim() });
    setReason("");
    setMessage({ tone: "success", text: OFFLINE_COPY.takenOffline });
    startRefresh(() => router.refresh());
  };

  const bringOnline = async () => {
    setBusy(true);
    setMessage(null);
    const error = await postJson(`${base}/online`);
    setBusy(false);
    setMessage(error ? { tone: "danger", text: error } : { tone: "success", text: OFFLINE_COPY.broughtOnline });
    if (!error) {
      setOffline(null);
      startRefresh(() => router.refresh());
    }
  };

  return (
    <Panel title={OFFLINE_COPY.panelTitle} id="offline-control">
      <div className="flex flex-col gap-3" data-testid="offline-control" data-offline={offline ? "true" : "false"}>
        {offline ? (
          <>
            <p className="text-body text-ink">{OFFLINE_COPY.offlineState(offline.by, offline.reason)}</p>
            <p className="text-dense text-ink-secondary">{OFFLINE_COPY.onlineIntro}</p>
            <div>
              <Button variant="secondary" disabled={readOnly || busy || refreshing} data-ready={ready || undefined} data-testid="bring-online" onClick={() => void bringOnline()}>
                <RotateCw {...ICON_INLINE} />
                {OFFLINE_COPY.bringOnline}
              </Button>
            </div>
          </>
        ) : (
          <>
            {variantOffline ? (
              <div className="flex flex-col gap-2" data-testid="variant-offline">
                <Notice>{OFFLINE_COPY.variantStillOffline(variantOffline)}</Notice>
                <div>
                  <Button variant="secondary" disabled={readOnly || busy || refreshing} onClick={() => void bringOnline()}>
                    <RotateCw {...ICON_INLINE} />
                    {OFFLINE_COPY.bringOnline}
                  </Button>
                </div>
              </div>
            ) : null}
            <p className="text-dense text-ink-secondary">{OFFLINE_COPY.offlineIntro}</p>
            <div>
              <Button
                variant="secondary"
                disabled={readOnly || busy || refreshing}
                data-ready={ready || undefined}
                data-testid="take-offline"
                onClick={() => {
                  setDialogError(null);
                  dialogRef.current?.showModal();
                }}
              >
                <CloudOff {...ICON_INLINE} />
                {OFFLINE_COPY.takeOffline}
              </Button>
            </div>
          </>
        )}
        {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
      </div>
      <dialog
        ref={dialogRef}
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        data-testid="offline-dialog"
        className="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-lg border border-line bg-surface p-0 shadow-float backdrop:bg-ink/40"
      >
        <form
          className="flex flex-col gap-4 p-5"
          onSubmit={(e) => {
            e.preventDefault();
            void takeOffline();
          }}
        >
          <h2 id={titleId} className="text-section font-semibold text-ink">
            {OFFLINE_COPY.dialogTitle}
          </h2>
          <div id={bodyId} className="flex flex-col gap-2">
            <p className="text-body text-ink">{OFFLINE_COPY.dialogBody}</p>
            {variantLanguage ? <p className="text-body text-ink">{OFFLINE_COPY.variant(variantLanguage)}</p> : null}
            {safety ? <Notice>{OFFLINE_COPY.safetyWarning}</Notice> : null}
          </div>
          <Field id={reasonId} label={OFFLINE_COPY.reasonLabel} help={OFFLINE_COPY.reasonHelp(minReason)}>
            <textarea
              id={reasonId}
              value={reason}
              rows={3}
              maxLength={500}
              aria-describedby={describedBy(reasonId, { help: true, error: !!dialogError })}
              aria-invalid={dialogError ? true : undefined}
              onChange={(e) => setReason(e.target.value)}
              className={`${textareaClass} min-h-20`}
            />
          </Field>
          {dialogError ? (
            <div role="alert">
              <FieldError id={`${reasonId}-error`}>{dialogError}</FieldError>
            </div>
          ) : null}
          <div className="flex flex-wrap justify-end gap-3">
            <Button type="button" variant="secondary" onClick={() => dialogRef.current?.close()} disabled={busy}>
              {OFFLINE_COPY.cancel}
            </Button>
            <Button type="submit" variant="destructive" disabled={busy} data-testid="confirm-offline">
              {busy ? OFFLINE_COPY.working : OFFLINE_COPY.confirm}
            </Button>
          </div>
        </form>
      </dialog>
    </Panel>
  );
}
