"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Notice } from "@/components/studio/Notice";
import { selectClass } from "@/components/studio/fields";
import { postJson } from "@/components/studio/postJson";
import { Button } from "@/components/ui/button";
import { useHydrated } from "@/components/useHydrated";
import { PLATFORM_COPY } from "@/lib/copy/platform";
import {
  DEFAULT_REVIEW_RULES,
  GRACE_DAY_CHOICES,
  OVERDUE_ACTIONS,
  REVIEW_PERIOD_CHOICES,
  UNIT_TYPES,
  rulesOf,
  type GraceDays,
  type OverdueAction,
  type ReviewPeriod,
  type ReviewRules,
  type ReviewSettings,
} from "@/lib/settings/reviewRules";

const C = PLATFORM_COPY.review;

/** Review date settings: default review period and overdue rule per type, the grace period, and the fixed safety rule. */
export function ReviewSettingsForm({ initial, readOnly }: { initial: ReviewSettings; readOnly: boolean }) {
  const router = useRouter();
  const ready = useHydrated();
  const [values, setValues] = useState<ReviewRules>(() => rulesOf(initial));
  // When the saved settings change (a save or Reset demo refreshed the screen), show them.
  const initialKey = JSON.stringify(initial);
  const [shownKey, setShownKey] = useState(initialKey);
  if (shownKey !== initialKey) {
    setShownKey(initialKey);
    setValues(rulesOf(initial));
  }
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const disabled = readOnly || saving;

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    const error = await postJson("/api/internal/settings/review", values);
    setSaving(false);
    if (!error) router.refresh();
    setResult(error ? { ok: false, text: error } : { ok: true, text: C.saved });
    requestAnimationFrame(() => resultRef.current?.focus());
  }

  return (
    <form data-testid="review-settings-form" data-ready={ready || undefined} onSubmit={save} noValidate className="flex flex-col gap-4">
      <p className="text-body text-ink-secondary">{C.intro}</p>
      <div className="flex flex-col divide-y divide-line border-y border-line">
        {UNIT_TYPES.map((t) => (
          <fieldset key={t} className="grid gap-3 py-3 sm:grid-cols-[8rem_minmax(0,12rem)_minmax(0,22rem)] sm:items-end" data-testid={`review-row-${t}`}>
            <legend className="sr-only">{C.types[t]}</legend>
            <p aria-hidden="true" className="text-body font-semibold text-ink sm:pb-2">
              {C.types[t]}
            </p>
            <div className="flex min-w-0 flex-col gap-1">
              <label htmlFor={`review-period-${t}`} className="text-dense text-ink-secondary">
                {C.periodLabel}
              </label>
              <select
                id={`review-period-${t}`}
                aria-label={`${C.periodLabel}: ${C.types[t]}`}
                value={values.periodMonths[t]}
                disabled={disabled}
                onChange={(e) => setValues((v) => ({ ...v, periodMonths: { ...v.periodMonths, [t]: Number(e.target.value) as ReviewPeriod } }))}
                className={selectClass}
              >
                {REVIEW_PERIOD_CHOICES.map((m) => (
                  <option key={m} value={m}>
                    {C.months(m)}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex min-w-0 flex-col gap-1">
              <label htmlFor={`review-overdue-${t}`} className="text-dense text-ink-secondary">
                {C.overdueLabel}
              </label>
              <select
                id={`review-overdue-${t}`}
                aria-label={`${C.overdueLabel}: ${C.types[t]}`}
                value={values.onOverdue[t]}
                disabled={disabled}
                onChange={(e) => setValues((v) => ({ ...v, onOverdue: { ...v.onOverdue, [t]: e.target.value as OverdueAction } }))}
                className={selectClass}
              >
                {OVERDUE_ACTIONS.map((a) => (
                  <option key={a} value={a}>
                    {C.overdueOptions[a]}
                  </option>
                ))}
              </select>
            </div>
          </fieldset>
        ))}
      </div>
      <p className="text-caption text-ink-secondary">{C.periodHelp}</p>
      <div className="flex flex-col gap-1">
        <label htmlFor="review-grace" className="text-dense font-semibold text-ink">
          {C.graceLabel}
        </label>
        <select
          id="review-grace"
          value={values.graceDays}
          disabled={disabled}
          aria-describedby="review-grace-help"
          onChange={(e) => setValues((v) => ({ ...v, graceDays: Number(e.target.value) as GraceDays }))}
          className={`${selectClass} max-w-48`}
        >
          {GRACE_DAY_CHOICES.map((d) => (
            <option key={d} value={d}>
              {C.days(d)}
            </option>
          ))}
        </select>
        <p id="review-grace-help" className="text-caption text-ink-secondary">
          {C.graceHelp}
        </p>
      </div>
      <p className="text-body text-ink-secondary">{C.expiryRule}</p>
      <div className="flex flex-col gap-1 rounded-md bg-canvas p-3" data-testid="review-safety-rule">
        <p className="text-dense font-semibold text-ink">{C.safetyTitle}</p>
        <p className="text-dense text-ink-secondary">{C.safetyRule}</p>
      </div>
      <div ref={resultRef} tabIndex={-1} aria-live="polite" className="outline-none">
        {result ? <Notice tone={result.ok ? "success" : "danger"}>{result.text}</Notice> : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={disabled}>
          {saving ? C.saving : C.save}
        </Button>
        <Button
          type="button"
          variant="ghost"
          disabled={disabled}
          onClick={() => {
            setValues(rulesOf(DEFAULT_REVIEW_RULES));
            setResult(null);
          }}
        >
          {C.restore}
        </Button>
        <span className="text-caption text-ink-muted" data-testid="review-settings-version">
          {C.version(initial.version)}
        </span>
      </div>
    </form>
  );
}
