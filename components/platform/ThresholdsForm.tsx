"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Notice } from "@/components/studio/Notice";
import { postJson } from "@/components/studio/postJson";
import { Button } from "@/components/ui/button";
import { useHydrated } from "@/components/useHydrated";
import { PLATFORM_COPY } from "@/lib/copy/platform";
import type { Thresholds } from "@/lib/domain/schemas";
import { belowDefault, DEFAULT_THRESHOLDS, THRESHOLD_BOUNDS, THRESHOLD_KEYS, thresholdsProblem, type ThresholdKey } from "@/lib/settings/thresholdRules";

const C = PLATFORM_COPY.settings;

const fieldClass =
  "h-9 w-32 rounded-md border border-line-strong bg-surface px-3 text-body text-ink tabular-nums hover:border-ink-muted focus-visible:border-brand-700 focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-brand-700 disabled:opacity-50";

/** The thresholds editor. Values are checked here for quick feedback and again, authoritatively, on the server. */
export function ThresholdsForm({ initial, readOnly }: { initial: Thresholds; readOnly: boolean }) {
  const router = useRouter();
  const ready = useHydrated();
  const [values, setValues] = useState<Record<ThresholdKey, string>>(
    () => Object.fromEntries(THRESHOLD_KEYS.map((k) => [k, String(initial[k])])) as Record<ThresholdKey, string>,
  );
  // When the saved values change (a save or Reset demo refreshed the screen), show them, keeping any outcome notice.
  const initialKey = JSON.stringify(initial);
  const [shownKey, setShownKey] = useState(initialKey);
  if (shownKey !== initialKey) {
    setShownKey(initialKey);
    setValues(Object.fromEntries(THRESHOLD_KEYS.map((k) => [k, String(initial[k])])) as Record<ThresholdKey, string>);
  }
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const resultRef = useRef<HTMLDivElement>(null);

  const [confirming, setConfirming] = useState<ThresholdKey[] | null>(null);
  const confirmRef = useRef<HTMLDivElement>(null);

  const parsedValues = () =>
    Object.fromEntries(THRESHOLD_KEYS.map((k) => [k, values[k].trim() === "" ? Number.NaN : Number(values[k])])) as Record<ThresholdKey, number>;

  function report(outcome: { ok: boolean; text: string }) {
    setResult(outcome);
    requestAnimationFrame(() => resultRef.current?.focus());
  }

  async function send(parsed: Record<ThresholdKey, number>) {
    setConfirming(null);
    setSaving(true);
    const error = await postJson("/api/internal/settings/thresholds", parsed);
    setSaving(false);
    if (!error) router.refresh();
    report(error ? { ok: false, text: error } : { ok: true, text: C.saved });
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    const parsed = parsedValues();
    const problem = thresholdsProblem(parsed);
    if (problem) return report({ ok: false, text: problem });
    // A value that loosens a safeguard below its default, and differs from what is saved, is confirmed first.
    const lower = belowDefault(parsed).filter((k) => parsed[k] !== initial[k]);
    if (lower.length > 0) {
      setResult(null);
      setConfirming(lower);
      requestAnimationFrame(() => confirmRef.current?.focus());
      return;
    }
    await send(parsed);
  }

  return (
    <form data-testid="thresholds-form" data-ready={ready || undefined} onSubmit={save} noValidate className="flex flex-col gap-4">
      <p className="text-body text-ink-secondary">{C.thresholdsIntro}</p>
      <div className="flex flex-col gap-4">
        {THRESHOLD_KEYS.map((key) => {
          const { min, max } = THRESHOLD_BOUNDS[key];
          const helpId = `threshold-${key}-help`;
          return (
            <div key={key} className="flex flex-col gap-1">
              <label htmlFor={`threshold-${key}`} className="text-dense font-semibold text-ink">
                {C.fields[key].label}
              </label>
              <input
                id={`threshold-${key}`}
                name={key}
                type="number"
                inputMode="decimal"
                step="any"
                min={min}
                max={max}
                required
                disabled={readOnly || saving}
                aria-describedby={helpId}
                value={values[key]}
                onChange={(e) => {
                  setValues((v) => ({ ...v, [key]: e.target.value }));
                  setConfirming(null);
                }}
                className={fieldClass}
              />
              <p id={helpId} className="text-caption text-ink-secondary">
                {C.fields[key].help} {C.rangeWithDefault(min, max, DEFAULT_THRESHOLDS[key])}
              </p>
            </div>
          );
        })}
      </div>
      <div ref={resultRef} tabIndex={-1} aria-live="polite" className="outline-none">
        {result ? <Notice tone={result.ok ? "success" : "danger"}>{result.text}</Notice> : null}
      </div>
      {confirming ? (
        <div ref={confirmRef} tabIndex={-1} data-testid="thresholds-confirm" className="flex flex-col gap-3 rounded-md bg-canvas p-3 outline-none">
          <p className="text-body text-ink">{C.confirmLower(confirming.map((k) => C.fields[k].label.toLowerCase()))}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" onClick={() => send(parsedValues())}>
              {C.confirmSave}
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setConfirming(null);
                requestAnimationFrame(() => document.getElementById(`threshold-${confirming[0]}`)?.focus());
              }}
            >
              {C.confirmBack}
            </Button>
          </div>
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={readOnly || saving || confirming !== null}>
          {saving ? C.saving : C.save}
        </Button>
        <Button
          type="button"
          variant="ghost"
          disabled={readOnly || saving}
          onClick={() => {
            setValues(Object.fromEntries(THRESHOLD_KEYS.map((k) => [k, String(DEFAULT_THRESHOLDS[k])])) as Record<ThresholdKey, string>);
            setResult(null);
          }}
        >
          {C.restore}
        </Button>
      </div>
    </form>
  );
}
