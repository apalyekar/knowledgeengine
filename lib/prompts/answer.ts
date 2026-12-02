import { z } from "zod";
import type { RiskPolicy } from "@/lib/domain/schemas";
import type { RiskDecision } from "@/lib/risk/decide";
import { CHANNEL_PROMPT_VERSION, channelProfile, type ChannelConfig } from "./channel";
import { CORE_PROMPT_VERSION, CORE_RULES, fenceUnits, type PromptUnit } from "./core";
import { RISK_CONTEXT_VERSION, riskContext } from "./risk";
import { fenceQuestion } from "./router";

/** Version ids are recorded on traces. Change the id whenever the wording changes. */
export const ANSWER_PROMPT_VERSION = "answer.v2";

export const ABSTAIN_REASONS = ["no_match", "insufficient_support", "out_of_scope", "medical_advice"] as const;

/**
 * Structured answer (spec 7.11). Optional fields of the spec are written as "none" and "" so the response schema
 * stays simple for the model; the orchestrator maps them back. A schema default (the fake AI) has no citations,
 * so it can never pass the citation check.
 */
export const AnswerSchema = z.object({
  abstain: z.boolean(),
  abstainReason: z.enum(["none", ...ABSTAIN_REASONS]),
  answer: z.string(),
  citations: z.array(z.object({ unitId: z.string(), version: z.number().int(), quote: z.string() })),
  scriptIds: z.array(z.string()),
  taskId: z.string(),
});
export type AnswerOutput = z.infer<typeof AnswerSchema>;

/** Extra code side rules per tier, on top of the governed policy's own wording. */
function tierRules(tier: RiskDecision["tier"]): string {
  if (tier === "R2") {
    return "This question needs the member's own record. Give general information only. Never say anything about this member's own claims, coverage, prescriptions or account. The identity step is added for you.";
  }
  if (tier === "R1") {
    return "Quote prices, copays and coverage rules only exactly as written in the units. If the units answer only part of the question, abstain. The required disclaimer is attached for you.";
  }
  return "Answer only what the units support.";
}

/**
 * Builds the layered answer prompt (spec 7.11a): core rules, risk context from the governed policy, the channel
 * profile, then the fenced published units and the fenced question. History is never part of this prompt; it is
 * only used by the rewrite step.
 */
export function buildAnswerPrompt(p: {
  tier: RiskDecision;
  policy: RiskPolicy & { version: number };
  channel: ChannelConfig;
  units: PromptUnit[];
  language: "en" | "es";
  question: string;
}): { system: string; user: string; versions: Record<string, string> } {
  const system = [
    CORE_RULES,
    `${riskContext(p.tier, p.policy)}\n${tierRules(p.tier.tier)}`,
    channelProfile(p.channel, p.language),
  ].join("\n\n");
  const user = `Prompt ${ANSWER_PROMPT_VERSION}.\n${fenceUnits(p.units)}\n\nAnswer this question using only the units above.\n\n${fenceQuestion(p.question)}`;
  return {
    system,
    user,
    versions: {
      core: CORE_PROMPT_VERSION,
      risk: RISK_CONTEXT_VERSION,
      channel: CHANNEL_PROMPT_VERSION,
      answer: ANSWER_PROMPT_VERSION,
      riskPolicy: String(p.policy.version),
    },
  };
}
