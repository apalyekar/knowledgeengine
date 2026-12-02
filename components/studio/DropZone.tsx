"use client";

import { useId, useRef, useState, useSyncExternalStore, type DragEvent, type ReactNode } from "react";
import { FolderOpen, Upload } from "lucide-react";
import { ICON_INLINE } from "@/components/shell/icons";
import { Button } from "@/components/ui/button";
import { INGEST_SCREEN } from "@/lib/copy/studio";
import { ACCEPT_ATTRIBUTE, droppedFolder } from "@/lib/studio/files";
import { cn } from "@/lib/utils";

const noopSubscribe = () => () => {};

type DropZoneProps = {
  disabled?: boolean;
  onFiles: (files: File[]) => void;
  /** A folder was dropped. Folder upload is on the roadmap, so the screen shows the roadmap message. */
  onFolder: () => void;
  /** Sample shortcuts, shown at the bottom of the zone. */
  children?: ReactNode;
};

/**
 * Spec 7.4a drop zone: files only. "Browse folder" is shown with a Coming soon tag and cannot be activated;
 * it stays focusable so keyboard and screen reader users get the same roadmap tooltip.
 */
export function DropZone({ disabled = false, onFiles, onFolder, children }: DropZoneProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  // Set once the zone is interactive, so automated checks wait for hydration before choosing files.
  const ready = useSyncExternalStore(noopSubscribe, () => true, () => false);
  const tipId = useId();
  const inputId = useId();

  const onDragOver = (e: DragEvent) => {
    if (disabled) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    setDragging(true);
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (disabled) return;
    if (droppedFolder(e.dataTransfer.items)) {
      onFolder();
      return;
    }
    const files = Array.from(e.dataTransfer.files);
    if (files.length) onFiles(files);
  };

  return (
    <div
      role="group"
      aria-label={INGEST_SCREEN.dropRegionLabel}
      data-testid="drop-zone"
      data-ready={ready || undefined}
      onDragOver={onDragOver}
      onDragEnter={onDragOver}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
      className={cn(
        "flex flex-col gap-4 rounded-lg border border-dashed border-line-strong bg-surface p-6 transition-colors",
        dragging && "border-brand-700 bg-brand-50",
        disabled && "opacity-70",
      )}
    >
      <div className="flex items-start gap-3">
        <Upload size={20} strokeWidth={1.75} aria-hidden="true" className="mt-0.5 shrink-0 text-ink-muted" />
        <div className="flex min-w-0 flex-col gap-3">
          <p className="text-lead font-semibold text-ink">{INGEST_SCREEN.dropTitle}</p>
          <div className="flex flex-wrap items-center gap-3">
            <input
              ref={inputRef}
              id={inputId}
              type="file"
              multiple
              accept={ACCEPT_ATTRIBUTE}
              disabled={disabled}
              data-testid="file-input"
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                e.target.value = "";
                if (files.length) onFiles(files);
              }}
            />
            <Button variant="secondary" disabled={disabled} onClick={() => inputRef.current?.click()}>
              <Upload {...ICON_INLINE} />
              {INGEST_SCREEN.browseFiles}
            </Button>
            <span className="group relative inline-flex">
              <button
                type="button"
                aria-disabled="true"
                aria-describedby={tipId}
                onClick={(e) => e.preventDefault()}
                className="inline-flex h-9 cursor-not-allowed items-center gap-2 rounded-md border border-line bg-canvas px-4 text-body font-semibold text-ink-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700"
              >
                <FolderOpen {...ICON_INLINE} />
                {INGEST_SCREEN.browseFolder}
                <span className="inline-flex h-5 items-center rounded-full bg-surface px-2 text-caption font-semibold text-ink-secondary">
                  {INGEST_SCREEN.comingSoon}
                </span>
              </button>
              <span
                id={tipId}
                role="tooltip"
                className="pointer-events-none invisible absolute top-full left-0 z-30 mt-2 w-72 rounded-md border border-line bg-surface px-3 py-2 text-dense text-ink shadow-float group-focus-within:visible group-hover:visible"
              >
                {INGEST_SCREEN.folderTooltip}
              </span>
            </span>
          </div>
          <p className="text-dense text-ink-secondary">{INGEST_SCREEN.accepted}</p>
          <p className="text-dense text-ink-secondary">{INGEST_SCREEN.madeUp}</p>
        </div>
      </div>
      {children ? <div className="border-t border-line pt-4">{children}</div> : null}
    </div>
  );
}
