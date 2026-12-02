import { CRISIS_FALLBACK, HANDOFF_FALLBACK, TRACE_COPY } from "@/lib/copy/answer";
import { TRACE_VIEW } from "@/lib/copy/channels";
import { RISK_CATEGORY_LABELS } from "@/lib/copy/risk";
import type { Trace, TraceStep } from "@/lib/domain/schemas";
import type { AnswerResponse } from "./answer";
import type { Suggestion } from "./suggestions";

type Lang = "en" | "es";

/**
 * What the member chat receives (spec 7.12): the answer text, the approved lines to append word for word, and
 * source lines with a title and version. No unit ids, risk tiers, trace ids, guided tasks or internal steps.
 */
export type MemberAnswer = {
  kind: "answer" | "abstained" | "handoff" | "urgent" | "error";
  language: Lang;
  /** Generated or abstention text. Empty for a handoff, where the approved lines are the whole reply. */
  text: string;
  /** Approved script lines in order, one array per script, shown exactly as written. */
  verbatim: string[][];
  sources: { title: string; version: number }[];
  notice?: string;
  /** Topics with approved answers to tap after a decline; each sends its question. Empty otherwise. */
  suggestions: Suggestion[];
  /** A second decline in a row: the reply is the short line, and the topics lead. */
  repeat?: true;
};

/**
 * Turns an engine response into the member view. A handoff shows only the approved script, so its lines never
 * appear twice; with no script the committed fallback message is used (988 and 911 for urgent safety).
 */
export function toMemberAnswer(r: AnswerResponse, opts: { showSources?: boolean } = {}): MemberAnswer {
  // The workspace setting "Show sources in member chat answers" (on by default). The trace and the advocate
  // view keep every citation whatever it says.
  const showSources = opts.showSources ?? true;
  const base = { language: r.language, ...(r.notice ? { notice: r.notice } : {}) };
  if (r.error) return { ...base, kind: "error", text: r.answer, verbatim: [], sources: [], suggestions: [] };
  if (r.risk?.tier === "R4" || r.handoff) {
    const urgent = r.risk?.tier === "R4";
    const scripts = r.scripts.map((s) => s.lines).filter((l) => l.length > 0);
    const fallback = (urgent ? CRISIS_FALLBACK : HANDOFF_FALLBACK)[r.language];
    return { ...base, kind: urgent ? "urgent" : "handoff", text: "", verbatim: scripts.length ? scripts : [fallback], sources: [], suggestions: [] };
  }
  return {
    ...base,
    kind: r.abstained ? "abstained" : "answer",
    text: r.answer,
    verbatim: r.scripts.map((s) => s.lines).filter((l) => l.length > 0),
    // Every cited unit, primary first (the same unit and version on every channel), so a price quoted from a
    // second unit always shows its source too.
    sources: r.abstained || !showSources ? [] : r.citations.map((c) => ({ title: c.title, version: c.version })),
    suggestions: r.abstained ? (r.suggestions ?? []) : [],
    ...(r.abstained && r.repeat ? { repeat: true as const } : {}),
  };
}

/** A model id as a product name for the Advocate's summary: "gemini-3.5-flash" becomes "Gemini 3.5 Flash". */
export function modelLabel(id: string): string {
  return id
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

/** Whether an advocate response is an approved process (R3 or R4) rather than a generated answer. */
export const isHandoff = (r: Pick<AnswerResponse, "handoff" | "risk">) => !!r.handoff || r.risk?.tier === "R4";

/**
 * The lines to read for an urgent safety answer: the approved script, else the committed fallback message (the
 * same text the engine sends as the answer), so the screen is never empty.
 */
export function urgentLines(r: Pick<AnswerResponse, "scripts" | "language">): { lines: string[]; fallback: boolean } {
  const script = r.scripts.find((s) => s.lines.length > 0);
  if (script) return { lines: script.lines, fallback: false };
  const fallback = CRISIS_FALLBACK[r.language] ?? CRISIS_FALLBACK.en;
  return { lines: fallback, fallback: true };
}

export type ConfidenceLevel = "high" | "medium" | "low";

/**
 * A plain confidence label from the grounding support score, the stricter of the two scores (decision log).
 * Null when nothing was generated (abstentions and approved processes).
 */
export function confidenceLevel(c: AnswerResponse["confidence"]): ConfidenceLevel | null {
  if (c.grounding === null) return null;
  if (c.grounding >= 0.85) return "high";
  if (c.grounding >= 0.7) return "medium";
  return "low";
}

/** Steps in the order they started. Router and retrieval run alongside the classifier, so they are recorded later. */
export function sortSteps(steps: TraceStep[]): TraceStep[] {
  return steps
    .map((s, i) => ({ s, i, t: Date.parse(s.startedAt) }))
    .sort((a, b) => (Number.isNaN(a.t) || Number.isNaN(b.t) || a.t === b.t ? a.i - b.i : a.t - b.t))
    .map((x) => x.s);
}

/**
 * The step that decided the outcome, as an index into the recorded steps: a blocking screen; for an abstention
 * the last step that abstained or failed; for an approved process the risk decision; otherwise the last
 * guardrail that passed (usually grounding or the required disclaimer).
 */
export function decidingStepIndex(trace: Pick<Trace, "steps" | "decision" | "risk">): number {
  const { steps } = trace;
  const lastIndex = (pred: (s: TraceStep) => boolean) => {
    for (let i = steps.length - 1; i >= 0; i--) if (pred(steps[i])) return i;
    return -1;
  };
  const blocked = steps.findIndex((s) => s.status === "blocked");
  if (blocked >= 0) return blocked;
  // The gaps queue record comes after the decision and never decides it, even when it fails.
  if (trace.decision === "abstained") return lastIndex((s) => s.name !== "gap" && (s.status === "abstain" || s.status === "error"));
  if (trace.risk && (trace.risk.tier === "R3" || trace.risk.tier === "R4")) return lastIndex((s) => s.name === "risk");
  return lastIndex((s) => s.name.startsWith("guardrail.") && s.status === "ok");
}

/** Tier codes, unit ids and unit references, which the Advocate's trace summary never shows. */
const INTERNAL = /\bR[0-4]\b|\bu_[A-Za-z0-9_-]+|@\d/;

/** Whether text names a tier code or a unit, which the Advocate's summary leaves out. */
export const namesInternals = (text: string) => INTERNAL.test(text);

/**
 * The detail line for a step in the Advocate's trace summary: plain copy with the category name instead of tier
 * codes, and no unit ids. Steps whose recorded detail names tiers or units get summary copy, or no detail.
 */
export function summaryDetail(step: TraceStep, risk: Trace["risk"] | undefined): string {
  const s = TRACE_VIEW.summaryDetails;
  const category = risk?.category ? (RISK_CATEGORY_LABELS[risk.category] ?? RISK_CATEGORY_LABELS.unclassified) : null;
  switch (step.name) {
    case "risk.rules":
      return step.detail === TRACE_COPY.noRuleMatch ? TRACE_COPY.noRuleMatch : s.ruleMatched;
    case "risk.classify":
      return step.status === "ok" ? s.classified : s.classifierFailed;
    case "risk":
      return category ? s.riskDecided(category) : s.riskGeneral;
    case "render":
      return step.status === "ok" ? s.rendered : s.scriptWithheld;
    case "missing_script":
      return s.missingScript;
    case "verbatim_hash_mismatch":
      return s.scriptWithheld;
    case "guardrail.disclaimer":
      if (step.status !== "ok") return TRACE_COPY.disclaimerWithheld;
      return step.detail === TRACE_COPY.disclaimerNone ? TRACE_COPY.disclaimerNone : s.disclaimerAttached;
    case "guardrail.citations":
      return step.status === "ok" ? TRACE_COPY.citationsOk : s.citationsWithheld;
    default:
      return INTERNAL.test(step.detail) ? "" : step.detail;
  }
}
