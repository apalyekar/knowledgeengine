"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Notice } from "@/components/studio/Notice";
import { postJson } from "@/components/studio/postJson";
import { Button } from "@/components/ui/button";
import { useHydrated } from "@/components/useHydrated";
import { PLATFORM_COPY } from "@/lib/copy/platform";
import type { AnswerDisplaySettings } from "@/lib/settings/displayRules";

const C = PLATFORM_COPY.answerDisplay;

/** Whether member chat answers show their source line. Advocates and the Answer API always get citations. */
export function AnswerDisplayForm({ initial, readOnly }: { initial: AnswerDisplaySettings; readOnly: boolean }) {
  const router = useRouter();
  const ready = useHydrated();
  const [show, setShow] = useState(initial.showMemberSources);
  const initialKey = JSON.stringify(initial);
  const [shownKey, setShownKey] = useState(initialKey);
  if (shownKey !== initialKey) {
    setShownKey(initialKey);
    setShow(initial.showMemberSources);
  }
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const disabled = readOnly || saving;

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    const error = await postJson("/api/internal/settings/answer-display", { showMemberSources: show });
    setSaving(false);
    if (!error) router.refresh();
    setResult(error ? { ok: false, text: error } : { ok: true, text: C.saved });
    requestAnimationFrame(() => resultRef.current?.focus());
  }

  return (
    <form data-testid="answer-display-form" data-ready={ready || undefined} onSubmit={save} noValidate className="flex flex-col gap-4">
      <div className="flex items-start gap-3">
        <input
          id="show-member-sources"
          type="checkbox"
          checked={show}
          disabled={disabled}
          aria-describedby="show-member-sources-help"
          onChange={(e) => setShow(e.target.checked)}
          className="mt-1 size-4 accent-brand-700"
        />
        <div className="flex flex-col gap-1">
          <label htmlFor="show-member-sources" className="text-body font-semibold text-ink">
            {C.label}
          </label>
          <p id="show-member-sources-help" className="text-dense text-ink-secondary">
            {C.help}
          </p>
        </div>
      </div>
      <p className="text-dense text-ink-secondary">{C.always}</p>
      <div ref={resultRef} tabIndex={-1} aria-live="polite" className="outline-none">
        {result ? <Notice tone={result.ok ? "success" : "danger"}>{result.text}</Notice> : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={disabled || show === initial.showMemberSources}>
          {saving ? C.saving : C.save}
        </Button>
        <span className="text-caption text-ink-muted" data-testid="answer-display-version">
          {PLATFORM_COPY.review.version(initial.version)}
        </span>
      </div>
    </form>
  );
}
