"use client";

import { useState } from "react";
import { Lock, LockOpen, Plus, Trash2 } from "lucide-react";
import { ICON_INLINE } from "@/components/shell/icons";
import { Button } from "@/components/ui/button";
import { EDITOR } from "@/lib/copy/studio";
import type { ScriptBody } from "@/lib/domain/schemas";
import { selectClass, textareaClass } from "../fields";

type ScriptEditorProps = {
  body: ScriptBody;
  onChange: (body: ScriptBody) => void;
  /** Usage and other fields. */
  readOnly: boolean;
  /** Verbatim lines: Author on a draft or a unit with requested changes only (spec 7.7). */
  verbatimEditable: boolean;
  /** The Author may unlock approved lines; saving then starts a new draft version through the edit route. */
  canStartDraft?: boolean;
  /** Puts the approved lines back when the Author locks them again without saving (other fields are kept). */
  resetLines?: () => void;
  /** The facts the notes describe: whether this version is waiting for approval, who approves, what is served. */
  status?: "draft" | "in_review" | "changes_requested" | "approved" | "retired";
  approvers?: string[];
  publishedVersion?: number | null;
};

const USAGES = Object.keys(EDITOR.usages) as ScriptBody["usage"][];

export function nextLineId(lines: readonly { id: string }[]): string {
  const used = new Set(lines.map((l) => l.id));
  let n = lines.length + 1;
  while (used.has(`l${n}`)) n++;
  return `l${n}`;
}

/**
 * Spec 7.7 script editor: every line shows a lock labeled "Verbatim (Legal)". On a draft the Author edits the
 * lines; on approved wording they show as locked text, and the Author can choose "Edit to start a new draft",
 * which unlocks them so that saving starts a new draft version. Any change goes to Legal approval again.
 */
export function ScriptEditor({
  body,
  onChange,
  readOnly,
  verbatimEditable,
  canStartDraft = false,
  resetLines,
  status = "approved",
  approvers = [EDITOR.approverNames.peer, EDITOR.approverNames.legal],
  publishedVersion = null,
}: ScriptEditorProps) {
  const [unlocked, setUnlocked] = useState(false);
  const linesEditable = verbatimEditable || (canStartDraft && unlocked);
  const mode = verbatimEditable ? "draft" : linesEditable ? "unlocked" : canStartDraft ? "locked" : "readOnly";
  const help = EDITOR.verbatimNote({ mode, status, approvers, publishedVersion });
  const setLines = (lines: ScriptBody["lines"]) => onChange({ ...body, lines });
  return (
    <div className="flex flex-col gap-6">
      <div className="flex max-w-xs flex-col gap-1.5">
        <label htmlFor="script-usage" className="text-body font-semibold text-ink">
          {EDITOR.usageLabel}
        </label>
        <select
          id="script-usage"
          value={body.usage}
          disabled={readOnly}
          onChange={(e) => onChange({ ...body, usage: e.target.value as ScriptBody["usage"] })}
          className={selectClass}
        >
          {USAGES.map((u) => (
            <option key={u} value={u}>
              {EDITOR.usages[u]}
            </option>
          ))}
        </select>
      </div>

      <fieldset className="flex flex-col gap-3">
        <legend className="mb-1 text-lead font-semibold text-ink">{EDITOR.linesTitle}</legend>
        <p id="verbatim-help" className="text-dense text-ink-secondary" data-testid="verbatim-help">
          {help}
        </p>
        {canStartDraft ? (
          <div>
            <Button
              variant="secondary"
              size="sm"
              data-testid="start-draft"
              onClick={() => {
                if (unlocked) resetLines?.();
                setUnlocked(!unlocked);
              }}
            >
              {unlocked ? <Lock {...ICON_INLINE} /> : <LockOpen {...ICON_INLINE} />}
              {unlocked ? EDITOR.cancelDraft : EDITOR.startDraft}
            </Button>
          </div>
        ) : null}
        {body.lines.map((line, i) => {
          const id = `line-${i}`;
          return (
            <div key={`${line.id}${i}`} className="flex flex-col gap-1.5 rounded-lg border border-line p-3" data-testid="script-line">
              <div className="flex items-center justify-between gap-2">
                {linesEditable ? (
                  <label htmlFor={id} className="text-dense font-semibold text-ink">
                    {EDITOR.lineLabel(i + 1)}
                  </label>
                ) : (
                  <span id={`${id}-label`} className="text-dense font-semibold text-ink">
                    {EDITOR.lineLabel(i + 1)}
                  </span>
                )}
                <div className="flex items-center gap-1">
                  <span className="inline-flex h-6 items-center gap-1 rounded-md bg-legal-tint px-2 text-caption font-semibold text-legal">
                    <Lock {...ICON_INLINE} />
                    {line.label}
                  </span>
                  {linesEditable ? (
                    <Button variant="ghost" size="icon-sm" aria-label={EDITOR.removeLine(i + 1)} onClick={() => setLines(body.lines.filter((_, j) => j !== i))}>
                      <Trash2 {...ICON_INLINE} />
                    </Button>
                  ) : null}
                </div>
              </div>
              {linesEditable ? (
                <textarea
                  id={id}
                  value={line.text}
                  rows={3}
                  aria-describedby="verbatim-help"
                  onChange={(e) => setLines(body.lines.map((l, j) => (j === i ? { ...l, text: e.target.value } : l)))}
                  className={`${textareaClass} min-h-16 font-medium`}
                />
              ) : (
                // Locked wording reads as text, not as a field that looks editable.
                <p id={id} data-locked="true" aria-labelledby={`${id}-label`} aria-describedby="verbatim-help" className="rounded-md bg-canvas px-3 py-2 text-body font-medium whitespace-pre-line text-ink">
                  {line.text}
                </p>
              )}
            </div>
          );
        })}
        {linesEditable ? (
          <div>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setLines([...body.lines, { id: nextLineId(body.lines), text: "", verbatim: true, label: EDITOR.verbatim }])}
            >
              <Plus {...ICON_INLINE} />
              {EDITOR.addLine}
            </Button>
          </div>
        ) : null}
      </fieldset>
    </div>
  );
}
