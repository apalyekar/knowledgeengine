"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Headset, LifeBuoy, Lightbulb, LoaderCircle, SendHorizontal } from "lucide-react";
import { ICON_INLINE } from "@/components/shell/icons";
import { Button } from "@/components/ui/button";
import type { MemberAnswer } from "@/lib/answer/channelView";
import { CONTACT_REQUEST, MEMBER_COPY, RESOURCES_PREFIX, SUGGESTIONS_LABEL } from "@/lib/copy/channels";
import type { Suggestion } from "@/lib/answer/suggestions";
import { cn } from "@/lib/utils";
import { useHydrated } from "@/components/useHydrated";
import { askEngine } from "./askEngine";
import { SuggestionList } from "./SuggestionList";
import { rememberUrgent, useUrgentPin } from "./urgentSession";

type Turn =
  | { id: number; role: "user"; text: string }
  | { id: number; role: "assistant"; answer: MemberAnswer; prefix?: string }
  | { id: number; role: "notice"; text: string };

/** Spec 7.12: the client sends the last 4 turns as history, for follow up rewriting only. */
const HISTORY_TURNS = 4;
// copy-lint-ignore: a media query, not user facing text.
const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";
/** Within this many pixels of the end, the conversation counts as read to the end and stays there on resize. */
const NEAR_END_PX = 48;
const KINDS = new Set(["answer", "abstained", "handoff", "urgent", "error"]);

const isMemberAnswer = (v: unknown): v is MemberAnswer =>
  !!v && typeof v === "object" && KINDS.has((v as MemberAnswer).kind) && Array.isArray((v as MemberAnswer).verbatim);

/** The plain text of an assistant turn, as sent back in history. */
const turnText = (a: MemberAnswer) => [a.text, ...a.verbatim.flat()].filter(Boolean).join(" ");

type HistoryTurn = { role: "user" | "assistant"; text: string };

function history(turns: Turn[]): HistoryTurn[] {
  const out: HistoryTurn[] = [];
  for (const t of turns) {
    if (t.role === "user") out.push({ role: "user", text: t.text });
    else if (t.role === "assistant" && t.answer.kind !== "error") out.push({ role: "assistant", text: turnText(t.answer) });
  }
  return out.slice(-HISTORY_TURNS).map((t) => ({ ...t, text: t.text.slice(0, 4000) }));
}

function Verbatim({ lines, urgent = false }: { lines: string[]; urgent?: boolean }) {
  return (
    <div data-testid="verbatim" className={cn("flex flex-col gap-2 rounded-md px-3 py-2", urgent ? "bg-surface" : "bg-canvas")}>
      {lines.map((line, i) => (
        <p key={i} className="text-lead text-ink">
          {line}
        </p>
      ))}
    </div>
  );
}

function AssistantBubble({
  turn,
  busy,
  onAsk,
}: {
  turn: Extract<Turn, { role: "assistant" }>;
  busy: boolean;
  onAsk: (question: string) => void;
}) {
  const a = turn.answer;
  const urgent = a.kind === "urgent";
  const suggestions = a.suggestions ?? [];
  return (
    <div
      data-testid="assistant-turn"
      data-kind={a.kind}
      lang={a.language}
      className={cn(
        "flex max-w-[92%] flex-col gap-2 self-start rounded-lg border px-4 py-3 break-words sm:max-w-[85%]",
        urgent ? "border-transparent bg-danger-tint" : "border-line bg-surface",
      )}
    >
      <span className="sr-only">{MEMBER_COPY.assistant}: </span>
      {turn.prefix ? (
        <p data-testid="resources-prefix" className="flex items-start gap-2 text-body font-semibold text-ink">
          <LifeBuoy {...ICON_INLINE} className="mt-0.5 shrink-0 text-danger" />
          {turn.prefix}
        </p>
      ) : null}
      {a.text ? <p className="text-lead whitespace-pre-line text-ink">{a.text}</p> : null}
      {a.verbatim.map((lines, i) => (
        <Verbatim key={i} lines={lines} urgent={urgent} />
      ))}
      {a.notice ? <p className="text-dense text-ink-secondary">{a.notice}</p> : null}
      {a.sources.length ? (
        <ul className="flex flex-col gap-0.5">
          {a.sources.map((s) => (
            <li key={`${s.title}-${s.version}`} data-testid="member-source" className="text-dense text-ink-secondary">
              {MEMBER_COPY.source(s.title, s.version)}
            </li>
          ))}
        </ul>
      ) : null}
      {/* After a second decline in a row the reply introduces the topics, so they follow it with no heading. */}
      <SuggestionList
        suggestions={suggestions}
        label={SUGGESTIONS_LABEL[a.language]}
        showLabel={!a.repeat}
        disabled={busy}
        onPick={onAsk}
        className={a.repeat ? undefined : "mt-1"}
      />
    </div>
  );
}

/**
 * Spec 7.12 and 8.8 member chat: bubbles, a source line under each answer, approved disclaimers appended word
 * for word, and the abstention copy with its next step and topics with approved answers to tap. It fills the
 * window like any chat: the question box stays at the bottom and only the conversation scrolls, above it. After
 * an urgent safety answer the safety message stays pinned above the conversation and every following answer
 * starts with the resources line (spec section 10). Talk to a person is always available and sends the contact
 * request, which the policy phrases answer with the approved Member Services message. Language is detected from
 * each question, so a member can simply write in Spanish.
 */
export function MemberChat({
  examples = { en: [], es: [] },
  responseSeconds = null,
}: {
  examples?: Record<"en" | "es", Suggestion[]>;
  /** The workspace's current reply time in seconds, or null to hide the line (too few recent answers). */
  responseSeconds?: number | null;
}) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [examplesOpen, setExamplesOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const nextId = useRef(1);
  const scrollRef = useRef<HTMLDivElement>(null);
  // An empty chat shows its greeting and examples from the top; the first message starts following the end.
  const atEnd = useRef(false);
  /** A scroll to the newest message is under way, so scroll events on the way there do not count as reading back. */
  const following = useRef(false);
  const ready = useHydrated();
  const inputId = useId();
  const helpId = useId();

  // Once the urgent safety message has been served in this tab, it stays pinned (through a new chat and a
  // reload). While the urgent answer itself is on screen the pin is a compact bar with 988 and 911, so the
  // message is never shown twice at once; otherwise the pin shows the full message, which the member can fold.
  const urgentPin = useUrgentPin();
  const last = turns.at(-1);
  const [urgentInView, setUrgentInView] = useState(false);
  const [folded, setFolded] = useState(false);
  const hasUrgentTurn = turns.some((t) => t.role === "assistant" && t.answer.kind === "urgent");
  const compact = (hasUrgentTurn && urgentInView) || folded;
  // The contact request goes in the language of the latest reply.
  const lastReply = turns.findLast((t) => t.role === "assistant");
  const language = lastReply?.role === "assistant" ? lastReply.answer.language : "en";

  useEffect(() => {
    const root = scrollRef.current;
    const bubbles = root?.querySelectorAll('[data-kind="urgent"]');
    const target = bubbles?.[bubbles.length - 1];
    if (!root || !target || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => setUrgentInView(entry.isIntersecting), { root, threshold: 0.25 });
    observer.observe(target);
    return () => observer.disconnect();
  }, [turns]);

  // Remembered only after the urgent answer is on screen as the latest turn, so the pin never flashes beside
  // the member's question for a frame.
  useEffect(() => {
    if (last?.role === "assistant" && last.answer.kind === "urgent") {
      rememberUrgent({ language: last.answer.language, verbatim: last.answer.verbatim });
    }
  }, [last]);

  // New messages scroll into view inside the conversation; the page itself never scrolls.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || (turns.length === 0 && !pending)) return;
    const reduce = window.matchMedia(REDUCED_MOTION).matches;
    atEnd.current = true;
    following.current = true;
    el.scrollTo({ top: el.scrollHeight, behavior: reduce ? "auto" : "smooth" });
  }, [turns.length, pending]);

  // When the conversation area gets shorter (a phone keyboard opens, the safety message unfolds), a member who
  // was reading the end stays at the end.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (atEnd.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  async function ask(question: string, fromDraft: boolean) {
    if (!question || inFlight.current) return;
    setExamplesOpen(false);
    inFlight.current = true;
    const prior = turns;
    const userTurn: Turn = { id: nextId.current++, role: "user", text: question };
    setTurns((t) => [...t, userTurn]);
    if (fromDraft) setDraft("");
    setPending(true);
    const outcome = await askEngine({ question, channel: "member", history: history(prior) }, isMemberAnswer);
    inFlight.current = false;
    setPending(false);
    const urgentBefore = urgentPin !== null || prior.some((t) => t.role === "assistant" && t.answer.kind === "urgent");
    setTurns((t) => {
      if (!outcome.ok) return [...t, { id: nextId.current++, role: "notice", text: outcome.message }];
      const a = outcome.data;
      const prefix = urgentBefore && a.kind !== "urgent" ? RESOURCES_PREFIX[a.language] : undefined;
      return [...t, { id: nextId.current++, role: "assistant", answer: a, ...(prefix ? { prefix } : {}) }];
    });
  }

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    void ask(draft.trim(), true);
  }

  function newChat() {
    if (inFlight.current) return;
    setExamplesOpen(false);
    atEnd.current = false;
    scrollRef.current?.scrollTo({ top: 0 });
    setTurns([]);
    setDraft("");
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Short windows (a phone held sideways, or with the keyboard open) keep the conversation and the box: the
          description and the new chat button step aside, and the title stays for screen readers. */}
      <div className="flex shrink-0 flex-wrap items-start justify-between gap-3 pb-3 [@media(max-height:560px)]:pb-0">
        <div className="min-w-0">
          <h1 className="text-page font-semibold text-ink [@media(max-height:560px)]:sr-only">{MEMBER_COPY.title}</h1>
          <p className="mt-1 text-body text-ink-secondary max-sm:hidden [@media(max-height:560px)]:hidden">{MEMBER_COPY.description}</p>
          {responseSeconds !== null ? (
            <p data-testid="response-time" className="mt-0.5 text-caption text-ink-muted [@media(max-height:560px)]:hidden">
              {MEMBER_COPY.responseTime(responseSeconds)}
            </p>
          ) : null}
        </div>
        {turns.length ? (
          <Button variant="secondary" size="sm" onClick={newChat} disabled={pending} className="[@media(max-height:560px)]:hidden">
            {MEMBER_COPY.newChat}
          </Button>
        ) : null}
      </div>

      {urgentPin ? (
        <section
          aria-label={MEMBER_COPY.pinnedLabel}
          data-testid="pinned-safety"
          data-compact={compact}
          lang={urgentPin.language}
          // It may shrink (its message scrolls) so the question box always keeps its place in a short window.
          className="mb-3 flex min-h-12 shrink flex-col gap-2 overflow-hidden rounded-lg bg-danger-tint px-4 py-2 shadow-float"
        >
          <div className="flex items-start justify-between gap-2">
            <h2 className="flex items-start gap-2 text-dense font-semibold text-ink sm:text-body">
              <LifeBuoy {...ICON_INLINE} className="mt-0.5 shrink-0 text-danger" />
              <span>
                <span className="sr-only">{MEMBER_COPY.pinnedLabel}: </span>
                {RESOURCES_PREFIX[urgentPin.language]}
              </span>
            </h2>
            {hasUrgentTurn && urgentInView ? null : (
              <Button
                variant="ghost"
                size="sm"
                className="shrink-0"
                aria-expanded={!compact}
                aria-controls="pinned-safety-message"
                onClick={() => setFolded((f) => !f)}
              >
                {compact ? MEMBER_COPY.showMessage : MEMBER_COPY.hideMessage}
              </Button>
            )}
          </div>
          {/* Kept in the page while folded (hidden), so the toggle's aria-controls always points at it. */}
          <div
            id="pinned-safety-message"
            data-testid="pinned-safety-message"
            hidden={compact}
            // Focusable so the message can be scrolled with the keyboard when it is taller than its box.
            tabIndex={compact ? -1 : 0}
            className="max-h-[20dvh] min-h-0 flex-col gap-2 overflow-y-auto sm:max-h-[40dvh] [&:not([hidden])]:flex"
          >
            {urgentPin.verbatim.map((lines, i) => (
              <div key={i} className="flex flex-col gap-1">
                {lines.map((line, j) => (
                  <p key={j} className="text-dense text-ink sm:text-body">
                    {line}
                  </p>
                ))}
              </div>
            ))}
          </div>
        </section>
      ) : null}

      <div
        role="log"
        aria-live="polite"
        aria-label={MEMBER_COPY.transcriptLabel}
        aria-busy={pending}
        ref={scrollRef}
        // Focusable so the conversation can be scrolled with the keyboard.
        tabIndex={0}
        onScroll={(e) => {
          const el = e.currentTarget;
          const near = el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR_END_PX;
          if (near) following.current = false;
          if (near || !following.current) atEnd.current = near;
        }}
        data-testid="chat-log"
        className="relative flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain rounded-md py-2 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700"
      >
        <div className="flex max-w-[92%] shrink-0 flex-col self-start rounded-lg border border-line bg-surface px-4 py-3 sm:max-w-[85%]">
          <p className="text-lead text-ink">{MEMBER_COPY.welcome}</p>
        </div>
        {turns.length === 0 ? (
          <SuggestionList
            suggestions={examples.en}
            label={MEMBER_COPY.tryAsking}
            disabled={pending}
            onPick={(q) => void ask(q, false)}
            className="max-w-[92%] shrink-0 self-start sm:max-w-[85%]"
            testId="examples"
          />
        ) : null}
        {turns.map((t) =>
          t.role === "user" ? (
            <div
              key={t.id}
              data-testid="user-turn"
              className="max-w-[92%] shrink-0 self-end rounded-lg bg-brand-700 px-4 py-3 text-lead break-words whitespace-pre-line text-white sm:max-w-[85%]"
            >
              <span className="sr-only">{MEMBER_COPY.you}: </span>
              {t.text}
            </div>
          ) : t.role === "assistant" ? (
            <AssistantBubble key={t.id} turn={t} busy={pending} onAsk={(q) => void ask(q, false)} />
          ) : (
            <div
              key={t.id}
              role="status"
              data-testid="chat-notice"
              className="max-w-[92%] shrink-0 self-start rounded-lg bg-canvas px-4 py-3 text-body text-ink-secondary sm:max-w-[85%]"
            >
              {t.text}
            </div>
          ),
        )}
        {pending ? (
          <div
            role="status"
            data-testid="chat-pending"
            className="flex max-w-[92%] shrink-0 items-center gap-2 self-start rounded-lg border border-line bg-surface px-4 py-3 text-body text-ink-secondary sm:max-w-[85%]"
          >
            <LoaderCircle {...ICON_INLINE} className="shrink-0 animate-spin motion-reduce:animate-none" />
            {MEMBER_COPY.pending}
          </div>
        ) : null}
      </div>

      <form
        onSubmit={onSubmit}
        className="flex shrink-0 flex-col gap-1 border-t border-line bg-canvas pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
        data-testid="chat-form"
        data-ready={ready || undefined}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label htmlFor={inputId} className="text-body font-semibold text-ink">
            {MEMBER_COPY.inputLabel}
          </label>
          <span className="flex flex-wrap items-center gap-2">
            {turns.length > 0 && examples[language].length > 0 ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-testid="examples-toggle"
                aria-expanded={examplesOpen}
                aria-controls="chat-examples"
                onClick={() => setExamplesOpen((o) => !o)}
              >
                <Lightbulb {...ICON_INLINE} />
                {MEMBER_COPY.exampleQuestions}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="secondary"
            size="sm"
            data-testid="talk-to-person"
            disabled={pending}
            onClick={() => void ask(CONTACT_REQUEST[language], false)}
          >
            <Headset {...ICON_INLINE} />
            {MEMBER_COPY.talkToPerson}
            </Button>
          </span>
        </div>
        {/* Kept in the page while closed (hidden), so the toggle's aria-controls always points at it. */}
        <div id="chat-examples" hidden={!examplesOpen || turns.length === 0}>
          <SuggestionList
            suggestions={examples[language]}
            label={MEMBER_COPY.tryAsking}
            disabled={pending}
            onPick={(q) => void ask(q, false)}
            className="max-h-[30dvh] overflow-y-auto py-1"
            testId="examples-menu"
          />
        </div>
        <div className="flex gap-2">
          {/* No name attribute: a submit before hydration reloads the page without the question in the address. */}
          <input
            id={inputId}
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={MEMBER_COPY.placeholder}
            aria-describedby={helpId}
            autoComplete="off"
            maxLength={1000}
            className="h-11 min-w-0 flex-1 rounded-md border border-line-strong bg-surface px-3 text-lead text-ink placeholder:text-ink-muted"
          />
          <Button type="submit" size="lg" disabled={pending || !draft.trim()} className="px-4">
            {pending ? (
              <LoaderCircle {...ICON_INLINE} className="animate-spin motion-reduce:animate-none" />
            ) : (
              <SendHorizontal {...ICON_INLINE} />
            )}
            <span>{pending ? MEMBER_COPY.sending : MEMBER_COPY.send}</span>
          </Button>
        </div>
        <p id={helpId} className="text-dense text-ink-secondary [@media(max-height:560px)]:sr-only">
          {MEMBER_COPY.inputHelp} {MEMBER_COPY.privacyNote}
        </p>
      </form>
    </div>
  );
}
