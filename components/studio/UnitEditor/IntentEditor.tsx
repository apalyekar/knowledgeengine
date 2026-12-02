"use client";

import { useId, useState } from "react";
import { Plus, X } from "lucide-react";
import { ICON_INLINE } from "@/components/shell/icons";
import { Button } from "@/components/ui/button";
import { EDITOR } from "@/lib/copy/studio";
import { selectClass } from "../fields";

export type IntentOption = { id: string; label: string };

type IntentEditorProps = {
  value: string[];
  options: IntentOption[];
  onChange: (ids: string[]) => void;
  readOnly: boolean;
};

/** Spec 7.7: the Author keeps, removes or adds intent tags suggested during extraction. */
export function IntentEditor({ value, options, onChange, readOnly }: IntentEditorProps) {
  const [pick, setPick] = useState("");
  const selectId = useId();
  const labelOf = (id: string) => options.find((o) => o.id === id)?.label ?? id;
  const available = options.filter((o) => !value.includes(o.id));

  return (
    <fieldset className="flex flex-col gap-2" data-testid="intent-editor">
      <legend className="mb-1 text-lead font-semibold text-ink">{EDITOR.intentsTitle}</legend>
      <p className="text-dense text-ink-secondary">{readOnly ? EDITOR.intentsHelpReadOnly : EDITOR.intentsHelp}</p>
      {value.length ? (
        <ul className="flex flex-wrap gap-2">
          {value.map((id) => (
            <li
              key={id}
              data-intent={id}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-line bg-canvas pr-1 pl-2 text-dense font-semibold text-ink-secondary"
            >
              {labelOf(id)}
              {!readOnly ? (
                <button
                  type="button"
                  aria-label={EDITOR.removeIntent(labelOf(id))}
                  onClick={() => onChange(value.filter((v) => v !== id))}
                  className="inline-flex size-5 items-center justify-center rounded-sm text-ink-muted hover:bg-line hover:text-ink focus-visible:outline-2 focus-visible:outline-brand-700"
                >
                  <X {...ICON_INLINE} />
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-dense text-warning">{EDITOR.intentsEmpty}</p>
      )}
      {!readOnly && available.length ? (
        <div className="flex flex-wrap items-end gap-2">
          <div className="flex min-w-60 flex-1 flex-col gap-1.5 sm:max-w-sm">
            <label htmlFor={selectId} className="text-dense font-semibold text-ink">
              {EDITOR.addIntentLabel}
            </label>
            <select id={selectId} value={pick} onChange={(e) => setPick(e.target.value)} className={selectClass}>
              <option value="">{EDITOR.chooseIntent}</option>
              {available.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
          <Button
            variant="secondary"
            disabled={!pick}
            onClick={() => {
              if (!pick) return;
              onChange([...value, pick]);
              setPick("");
            }}
          >
            <Plus {...ICON_INLINE} />
            {EDITOR.addIntent}
          </Button>
        </div>
      ) : null}
    </fieldset>
  );
}
