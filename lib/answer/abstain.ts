import { ABSTAIN_COPY, ANSWER_COPY, REPEAT_ABSTAIN_COPY } from "@/lib/copy/answer";
import type { ChannelConfig } from "@/lib/prompts/channel";

/**
 * Why an answer was withheld. The first four are spec 7.11; `blocked` is the input guardrail, `ai_cap` the daily
 * AI call cap and `error` an upstream or internal failure (spec 7.14 503, never a made up answer).
 */
export type AbstainReason =
  | "no_match"
  | "insufficient_support"
  | "out_of_scope"
  | "medical_advice"
  | "blocked"
  | "ai_cap"
  | "error";

/** Declines that mean no approved answer fits, after which topics with approved answers are offered. */
export const SUGGESTION_REASONS: ReadonlySet<AbstainReason> = new Set(["no_match", "insufficient_support", "out_of_scope"]);

/** The channel appropriate message for an abstention (spec 7.12, 7.14). */
export function abstainMessage(reason: AbstainReason, channel: ChannelConfig["channel"], language: "en" | "es"): string {
  if (reason === "blocked") return ANSWER_COPY.blocked[language];
  if (reason === "ai_cap") return ANSWER_COPY.aiCap[language];
  if (reason === "error") return ANSWER_COPY.unavailable[language];
  return ABSTAIN_COPY[channel][language];
}

/** The member chat's line for a second decline in a row, with or without topics to tap. */
export function repeatAbstainMessage(language: "en" | "es", withTopics: boolean): string {
  return REPEAT_ABSTAIN_COPY[withTopics ? "topics" : "noTopics"][language];
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();
const DECLINES = new Set(
  [
    ...Object.values(ABSTAIN_COPY.member),
    ...Object.values(ABSTAIN_COPY.external),
    ...Object.values(REPEAT_ABSTAIN_COPY.topics),
    ...Object.values(REPEAT_ABSTAIN_COPY.noTopics),
  ].map(squash),
);

/**
 * Whether the latest turn of the history is the engine's "no approved answer" reply, so the next decline is a
 * second one in a row. Only the wording is compared; nothing in the history is trusted for anything else.
 */
export function followsDecline(history: { role: string; text: string }[] | undefined): boolean {
  const last = history?.at(-1);
  return last?.role === "assistant" && DECLINES.has(squash(last.text));
}
