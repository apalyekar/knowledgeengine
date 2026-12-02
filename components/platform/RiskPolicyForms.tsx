"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Notice } from "@/components/studio/Notice";
import { postJson } from "@/components/studio/postJson";
import { Button } from "@/components/ui/button";
import { useHydrated } from "@/components/useHydrated";
import { PLATFORM_COPY } from "@/lib/copy/platform";
import type { RiskPolicy } from "@/lib/domain/schemas";

const C = PLATFORM_COPY.riskPolicy;

type Result = { ok: boolean; text: string } | null;

const fieldClass =
  "w-full rounded-md border border-line-strong bg-surface px-3 py-2 text-body text-ink hover:border-ink-muted focus-visible:border-brand-700 focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-brand-700 disabled:opacity-50";

function useResult() {
  const [result, setResult] = useState<Result>(null);
  const ref = useRef<HTMLDivElement>(null);
  const show = (r: Result) => {
    setResult(r);
    requestAnimationFrame(() => ref.current?.focus());
  };
  const node = (
    <div ref={ref} tabIndex={-1} aria-live="polite" className="outline-none">
      {result ? <Notice tone={result.ok ? "success" : "danger"}>{result.text}</Notice> : null}
    </div>
  );
  return { show, node, clear: () => setResult(null) };
}

/** The outcome of a proposal or decision, shown after the screen reloads, with focus moved to it. */
export function ResultNotice({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
    // Shown once: drop ?done= from the address so a reload does not show it again.
    const url = new URL(window.location.href);
    if (url.searchParams.has("done")) {
      url.searchParams.delete("done");
      window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    }
  }, [text]);
  return (
    <div ref={ref} tabIndex={-1} className="outline-none" data-testid="policy-result">
      <Notice tone="success">{text}</Notice>
    </div>
  );
}

/** Legal's decision on a waiting proposal: a comment, then approve or reject (spec 7.17a, acceptance 22f). */
export function RiskPolicyDecision({ version, readOnly }: { version: number; readOnly: boolean }) {
  const router = useRouter();
  const [comment, setComment] = useState("");
  const [working, setWorking] = useState<"approved" | "rejected" | null>(null);
  const ready = useHydrated();
  const { show, node } = useResult();

  async function decide(decision: "approved" | "rejected") {
    setWorking(decision);
    const error = await postJson("/api/internal/risk-policy/decide", { version, decision, ...(comment.trim() ? { comment: comment.trim() } : {}) });
    setWorking(null);
    // On success the proposal leaves the screen, so the outcome is shown by the page from the address.
    if (error) show({ ok: false, text: error });
    else router.replace(`/platform/risk-policy?done=${decision}`, { scroll: false });
  }

  return (
    <div className="flex flex-col gap-3" data-testid="policy-decision" data-ready={ready || undefined}>
      <div className="flex flex-col gap-1">
        <label htmlFor="policy-comment" className="text-dense font-semibold text-ink">
          {C.decide.comment}
        </label>
        <textarea
          id="policy-comment"
          rows={3}
          maxLength={2000}
          value={comment}
          disabled={readOnly || working !== null}
          aria-describedby="policy-comment-help"
          onChange={(e) => setComment(e.target.value)}
          className={fieldClass}
        />
        <p id="policy-comment-help" className="text-caption text-ink-secondary">
          {C.decide.commentHelp}
        </p>
      </div>
      {node}
      <div className="flex flex-wrap gap-2">
        <Button disabled={readOnly || working !== null} onClick={() => decide("approved")}>
          {working === "approved" ? C.decide.working : C.decide.approve}
        </Button>
        <Button variant="secondary" disabled={readOnly || working !== null} onClick={() => decide("rejected")}>
          {working === "rejected" ? C.decide.working : C.decide.reject}
        </Button>
      </div>
    </div>
  );
}

type RuleOption = { label: string; rule: RiskPolicy["rules"][number] };

/** The Admin's proposal: replace the phrases of one rule. Legal approves before it takes effect. */
export function ProposePhrases({
  baseVersion,
  rules,
  options,
  readOnly,
}: {
  baseVersion: number;
  rules: RiskPolicy["rules"];
  options: RuleOption[];
  readOnly: boolean;
}) {
  const router = useRouter();
  const ready = useHydrated();
  const [index, setIndex] = useState(0);
  const [text, setText] = useState(() => (options[0]?.rule.phrases ?? []).join("\n"));
  const [working, setWorking] = useState(false);
  const { show, node, clear } = useResult();
  const combinations = options[index]?.rule.combinations?.length ?? 0;
  const wholeMessages = options[index]?.rule.wholeMessages?.length ?? 0;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const phrases = [...new Set(text.split("\n").map((p) => p.trim()).filter(Boolean))];
    const next = rules.map((r, i) => (i === index ? { ...r, phrases } : r));
    setWorking(true);
    const error = await postJson("/api/internal/risk-policy/propose", { baseVersion, rules: next });
    setWorking(false);
    if (error) show({ ok: false, text: error });
    else router.replace("/platform/risk-policy?done=proposed", { scroll: false });
  }

  return (
    <form data-testid="propose-form" data-ready={ready || undefined} onSubmit={submit} className="flex flex-col gap-3">
      <p className="text-body text-ink-secondary">{C.propose.intro}</p>
      <div className="flex flex-col gap-1">
        <label htmlFor="policy-rule" className="text-dense font-semibold text-ink">
          {C.propose.rule}
        </label>
        <select
          id="policy-rule"
          value={index}
          disabled={readOnly || working}
          onChange={(e) => {
            const i = Number(e.target.value);
            setIndex(i);
            setText((options[i]?.rule.phrases ?? []).join("\n"));
            clear();
          }}
          className={`${fieldClass} h-9 py-0 sm:w-96`}
        >
          {options.map((o, i) => (
            <option key={i} value={i}>
              {o.label}
            </option>
          ))}
        </select>
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor="policy-phrases" className="text-dense font-semibold text-ink">
          {C.propose.phrases}
        </label>
        <textarea
          id="policy-phrases"
          rows={8}
          value={text}
          disabled={readOnly || working}
          aria-describedby="policy-phrases-help"
          onChange={(e) => setText(e.target.value)}
          className={`${fieldClass} font-mono text-dense`}
        />
        <p id="policy-phrases-help" className="text-caption text-ink-secondary">
          {C.propose.phrasesHelp} {combinations > 0 ? C.propose.combinations(combinations) : ""}{" "}
          {wholeMessages > 0 ? C.propose.wholeMessages(wholeMessages) : ""}
        </p>
      </div>
      {node}
      <div>
        <Button type="submit" disabled={readOnly || working}>
          {working ? C.propose.working : C.propose.submit}
        </Button>
      </div>
    </form>
  );
}
