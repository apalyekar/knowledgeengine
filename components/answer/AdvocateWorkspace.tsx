"use client";

import { useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { LoaderCircle, PhoneForwarded } from "lucide-react";
import { ICON_INLINE } from "@/components/shell/icons";
import { Notice } from "@/components/studio/Notice";
import { EmptyState, Panel } from "@/components/studio/Panel";
import { RiskBanner } from "@/components/status/RiskBanner";
import { Button } from "@/components/ui/button";
import type { AnswerResponse } from "@/lib/answer/answer";
import type { AdvocateExampleGroup } from "@/lib/answer/advocateExamples";
import { confidenceLevel, isHandoff, urgentLines } from "@/lib/answer/channelView";
import { ADVOCATE_COPY, RISK_BANNER } from "@/lib/copy/channels";
import { AnswerCard, WhyLink } from "./AnswerCard";
import { useHydrated } from "@/components/useHydrated";
import { askEngine } from "./askEngine";
import { FallbackScriptPanel, ScriptPanel } from "./ScriptPanel";
import { SuggestionList } from "./SuggestionList";
import { TaskStepper } from "./TaskStepper";

type State =
  | { kind: "idle" }
  | { kind: "pending"; question: string }
  | { kind: "done"; question: string; result: AnswerResponse }
  | { kind: "failed"; question: string; message: string };

/**
 * The last answer in this browser tab, kept in memory so going to Why this answer and back keeps it on screen.
 * Nothing is stored in the browser; a reload starts empty.
 */
let lastAnswer: Extract<State, { kind: "done" }> | null = null;

const isAnswer = (v: unknown): v is AnswerResponse =>
  !!v && typeof v === "object" && typeof (v as AnswerResponse).traceId === "string" && typeof (v as AnswerResponse).answer === "string";

/** One answer for the advocate: banner, answer card, script panel and guided task, laid out per spec 8.7 and 8.8a. */
function Result({ result, whyHref, onAsk }: { result: AnswerResponse; whyHref: string; onAsk: (question: string) => void }) {
  const [transferred, setTransferred] = useState(false);
  const urgent = result.risk?.tier === "R4";
  const handoff = isHandoff(result);
  const task = result.task ? <TaskStepper key={`${result.traceId}-task`} task={result.task} /> : null;

  if (result.error) {
    return (
      <div className="flex flex-col gap-3">
        <Notice>{result.answer}</Notice>
        <div>
          <WhyLink href={whyHref} />
        </div>
      </div>
    );
  }

  if (handoff) {
    const urgentScript = urgent ? urgentLines(result) : null;
    const script = urgentScript?.fallback ? (
      <FallbackScriptPanel lines={urgentScript.lines} />
    ) : result.scripts.length ? (
      <ScriptPanel scripts={result.scripts} clinical={urgent} />
    ) : (
      <FallbackScriptPanel lines={result.answer ? [result.answer] : []} />
    );
    return (
      <div className="flex flex-col gap-6">
        {result.risk ? <RiskBanner risk={result.risk} handoff={result.handoff} hasTask={!!result.task} /> : null}
        <PanelPair first={script} second={task} />
        {result.notice ? <Notice>{result.notice}</Notice> : null}
        <div className="flex flex-wrap items-center gap-4">
          {urgent ? (
            <Button variant="destructive" onClick={() => setTransferred(true)} aria-describedby={transferred ? "transfer-note" : undefined}>
              <PhoneForwarded {...ICON_INLINE} />
              {RISK_BANNER.warmTransfer}
            </Button>
          ) : null}
          <WhyLink href={whyHref} />
        </div>
        {transferred ? (
          <p id="transfer-note" role="status" className="text-body text-ink">
            {RISK_BANNER.transferNoted}
          </p>
        ) : null}
      </div>
    );
  }

  const card = (
    <AnswerCard
      text={result.answer}
      citations={result.citations}
      confidence={result.abstained ? null : confidenceLevel(result.confidence)}
      stale={result.stale}
      abstained={result.abstained}
      notice={result.notice}
      whyHref={whyHref}
    />
  );
  // R2 (spec 7.17a): the advocate sees the verify identity task first, then the general answer.
  const identityFirst = result.risk?.tier === "R2" && task;
  const scripts = result.scripts.length ? <ScriptPanel scripts={result.scripts} /> : null;
  // After a decline for lack of an approved answer: topics with approved answers, each asked with one select.
  const suggestions = result.abstained && result.suggestions?.length ? (
    <SuggestionList suggestions={result.suggestions} label={ADVOCATE_COPY.suggestionsTitle} onPick={onAsk} />
  ) : null;
  return (
    <div className="flex flex-col gap-6">
      {identityFirst ? task : null}
      {card}
      {suggestions}
      <PanelPair first={scripts} second={identityFirst ? null : task} />
    </div>
  );
}

/** Two panels side by side on wide screens (spec 8.7), or one panel at full width. */
function PanelPair({ first, second }: { first: ReactNode; second: ReactNode }) {
  if (!first && !second) return null;
  if (!first || !second) return <>{first ?? second}</>;
  return (
    <div className="grid items-start gap-6 lg:grid-cols-2">
      {first}
      {second}
    </div>
  );
}

/**
 * Spec 7.12 and 8.7 advocate workspace. The question box stays usable while an answer is on its way (live
 * answers take 10 to 40 seconds); a second submit waits for the first, and a failure leaves the box ready.
 */
export function AdvocateWorkspace({ traceBase, exampleGroups = [] }: { traceBase: string; exampleGroups?: AdvocateExampleGroup[] }) {
  const [question, setQuestion] = useState("");
  const [state, setState] = useState<State>(() => lastAnswer ?? { kind: "idle" });
  const inFlight = useRef(false);
  const [asked, setAsked] = useState(0);
  const inputId = useId();
  const helpId = useId();
  const pending = state.kind === "pending";
  const ready = useHydrated();

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    void ask(question.trim());
  }

  /** A topic picked after a decline is asked as typed, and stays in the box so it can be changed. */
  function askTopic(q: string) {
    if (inFlight.current) return;
    setQuestion(q);
    void ask(q);
  }

  async function ask(q: string) {
    if (!q || inFlight.current) return;
    inFlight.current = true;
    setAsked((n) => n + 1);
    setState({ kind: "pending", question: q });
    const outcome = await askEngine({ question: q, channel: "advocate" }, isAnswer);
    inFlight.current = false;
    if (outcome.ok) {
      lastAnswer = { kind: "done", question: q, result: outcome.data };
      setState(lastAnswer);
    } else {
      lastAnswer = null;
      setState({ kind: "failed", question: q, message: outcome.message });
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <form
        onSubmit={onSubmit}
        className="flex flex-col gap-1"
        aria-label={ADVOCATE_COPY.title}
        data-testid="advocate-form"
        data-ready={ready || undefined}
      >
        <label htmlFor={inputId} className="text-body font-semibold text-ink">
          {ADVOCATE_COPY.questionLabel}
        </label>
        <div className="flex flex-col gap-2 sm:flex-row">
          {/* No name attribute: a submit before hydration reloads the page without the question in the address. */}
          <input
            id={inputId}
            type="text"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder={ADVOCATE_COPY.questionPlaceholder}
            aria-describedby={helpId}
            autoComplete="off"
            maxLength={1000}
            className="h-11 min-w-0 flex-1 rounded-md border border-line-strong bg-surface px-3 text-lead text-ink placeholder:text-ink-muted"
          />
          <Button type="submit" size="lg" disabled={pending || !question.trim()} aria-disabled={pending || !question.trim()}>
            {pending ? <LoaderCircle {...ICON_INLINE} className="animate-spin motion-reduce:animate-none" /> : null}
            {pending ? ADVOCATE_COPY.asking : ADVOCATE_COPY.ask}
          </Button>
        </div>
        <p id={helpId} className="text-dense text-ink-secondary">
          {ADVOCATE_COPY.questionHelp}
        </p>
        {/* Example questions from the seeded advocate list, grouped: one select fills the box and asks. */}
        {exampleGroups.length ? (
          <section aria-labelledby={`${inputId}-examples`} data-testid="examples" className="mt-2 flex flex-col gap-3">
            <p id={`${inputId}-examples`} className="text-dense font-semibold text-ink-secondary">
              {ADVOCATE_COPY.tryAsking}
            </p>
            {exampleGroups.map((g) => (
              <SuggestionList
                key={g.id}
                suggestions={g.examples}
                label={ADVOCATE_COPY.exampleGroups[g.id]}
                disabled={pending}
                onPick={askTopic}
                testId={`examples-${g.id}`}
                small
              />
            ))}
          </section>
        ) : null}
      </form>

      <div aria-live="polite" aria-busy={pending} data-testid="advocate-result" data-state={state.kind} data-asked={asked}>
        {state.kind === "idle" ? (
          <Panel title={ADVOCATE_COPY.answerTitle}>
            <EmptyState text={ADVOCATE_COPY.emptyState} />
          </Panel>
        ) : null}
        {state.kind !== "idle" ? (
          <p className="mb-3 text-dense text-ink-secondary">
            {ADVOCATE_COPY.askedLabel}: <span className="text-ink">{state.question}</span>
          </p>
        ) : null}
        {state.kind === "pending" ? (
          <Panel title={ADVOCATE_COPY.pendingTitle}>
            <div className="flex flex-col gap-3" role="status">
              <p className="flex items-center gap-2 text-body text-ink">
                <LoaderCircle {...ICON_INLINE} className="shrink-0 animate-spin text-ink-secondary motion-reduce:animate-none" />
                {ADVOCATE_COPY.pendingText}
              </p>
              <div aria-hidden="true" className="flex flex-col gap-2">
                <div className="h-4 w-11/12 animate-pulse rounded bg-canvas motion-reduce:animate-none" />
                <div className="h-4 w-4/5 animate-pulse rounded bg-canvas motion-reduce:animate-none" />
                <div className="h-4 w-2/3 animate-pulse rounded bg-canvas motion-reduce:animate-none" />
              </div>
            </div>
          </Panel>
        ) : null}
        {state.kind === "failed" ? (
          <Panel title={ADVOCATE_COPY.errorTitle}>
            <Notice>{state.message}</Notice>
          </Panel>
        ) : null}
        {state.kind === "done" ? (
          <Result
            key={state.result.traceId}
            result={state.result}
            whyHref={`${traceBase}/${encodeURIComponent(state.result.traceId)}`}
            onAsk={askTopic}
          />
        ) : null}
      </div>
    </div>
  );
}
