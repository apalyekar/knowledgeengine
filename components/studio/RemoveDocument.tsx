"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Trash2 } from "lucide-react";
import { ICON_INLINE } from "@/components/shell/icons";
import { Button } from "@/components/ui/button";
import { useHydrated } from "@/components/useHydrated";
import { SOURCES_SCREEN } from "@/lib/copy/studio";
import { Notice } from "./Notice";
import { Panel } from "./Panel";
import { postJson } from "./postJson";

type RemoveDocumentProps = {
  sourceId: string;
  title: string;
  /** Pieces that come only from this document, and pieces that also come from others. */
  retire: number;
  keep: number;
  drafts: number;
  /** Disclaimers that stay published because pieces that keep serving require them. */
  held: number;
  readOnly: boolean;
};

/**
 * "Remove document" for Legal and Admin, with a confirm dialog that states how many pieces are affected.
 * Removal retires pieces; nothing is deleted. Uses the native dialog element, which keeps focus inside it,
 * closes with Escape and returns focus to the button.
 */
export function RemoveDocument({ sourceId, title, retire, keep, drafts, held, readOnly }: RemoveDocumentProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, startRefresh] = useTransition();
  const router = useRouter();
  const ready = useHydrated();
  const titleId = useId();
  const bodyId = useId();

  const confirm = async () => {
    setBusy(true);
    setError(null);
    const message = await postJson(`/api/internal/sources/${encodeURIComponent(sourceId)}/remove`);
    setBusy(false);
    if (message) {
      setError(message);
      return;
    }
    dialogRef.current?.close();
    startRefresh(() => router.refresh());
  };

  return (
    <Panel title={SOURCES_SCREEN.removeTitle} id="remove-document">
      <div className="flex flex-col gap-3">
        <p className="text-body text-ink-secondary">{SOURCES_SCREEN.removeIntro}</p>
        <div>
          <Button
            variant="destructive"
            disabled={readOnly || busy || refreshing}
            data-testid="remove-document"
            data-ready={ready || undefined}
            onClick={() => {
              setError(null);
              dialogRef.current?.showModal();
            }}
          >
            <Trash2 {...ICON_INLINE} />
            {SOURCES_SCREEN.removeAction}
          </Button>
        </div>
      </div>
      <dialog
        ref={dialogRef}
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        data-testid="remove-dialog"
        className="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-lg border border-line bg-surface p-0 shadow-float backdrop:bg-ink/40"
      >
        <div className="flex flex-col gap-4 p-5">
          <h2 id={titleId} className="text-section font-semibold text-ink [overflow-wrap:anywhere]">
            {SOURCES_SCREEN.removeDialogTitle(title)}
          </h2>
          <p id={bodyId} className="text-body text-ink">
            {SOURCES_SCREEN.removeDialogBody(retire, keep, drafts, held)}
          </p>
          {error ? <Notice tone="danger">{error}</Notice> : null}
          <div className="flex flex-wrap justify-end gap-3">
            <Button variant="secondary" onClick={() => dialogRef.current?.close()} disabled={busy}>
              {SOURCES_SCREEN.removeCancel}
            </Button>
            <Button variant="destructive" onClick={() => void confirm()} disabled={busy} data-testid="confirm-remove">
              {busy ? SOURCES_SCREEN.removing : SOURCES_SCREEN.removeConfirm}
            </Button>
          </div>
        </div>
      </dialog>
    </Panel>
  );
}
