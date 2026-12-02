import { getAi } from "@/lib/ai/ai";
import type { RiskPolicy, TraceStep } from "@/lib/domain/schemas";
import { RISK_PROMPT_VERSION, riskSchema, riskSystem, riskUser, type RiskModelOutput } from "@/lib/prompts/risk";
import { AiCapError } from "@/lib/workspace/usage";
import { higherTier, tierRank, type RiskDecision, type Tier } from "./decide";
import { soundsExpedited } from "./rules";

/**
 * The policy category for a question the classifier could not place: a person handoff (the policy maps it to
 * a supervisor). Used when the classifier fails twice, and when the model says R3 or higher without a category.
 * The model is never offered this category.
 */
export const UNCLASSIFIED_CATEGORY = "unclassified";

/**
 * The model side of the decision when the classifier cannot be used: R3, so no answer is generated. Without the
 * classifier only the rule floor has looked at the question, and a missed R3 (for example stopping a blood
 * thinner) must not reach generation, even when the failure is provoked by crafted text. A rule hit still wins
 * in decideRisk, with its own category.
 */
export const CLASSIFIER_FALLBACK_TIER: Tier = "R3";

/** Attempts when no rule hit applies: the first call and one retry. */
const MAX_ATTEMPTS = 2;

/** The lowest tier a category implies: the highest tier of any policy rule in it, and R2 for member_specific. */
function categoryFloor(policy: RiskPolicy, category: string | undefined): Tier {
  if (!category) return "R0";
  if (category === UNCLASSIFIED_CATEGORY) return "R3";
  let floor: Tier = category === "member_specific" ? "R2" : "R0";
  for (const r of policy.rules) if (r.category === category) floor = higherTier(floor, r.tier);
  return floor;
}

const realCategory = (c: string): string | undefined => (c === "none" ? undefined : c);

/** A tier with its category raised to the category's floor; urgent safety always routes to the safety script. */
function settle(policy: RiskPolicy, tier: Tier, category: string | undefined): { tier: Tier; category?: string } {
  const settled = higherTier(tier, categoryFloor(policy, category));
  if (settled === "R4" && policy.categoryMap.safety) return { tier: settled, category: "safety" };
  return category ? { tier: settled, category } : { tier: settled };
}

function toDecision(text: string, policy: RiskPolicy, out: RiskModelOutput): RiskDecision {
  const alternative =
    out.alternativeTier === "none" ? undefined : settle(policy, out.alternativeTier, realCategory(out.alternativeCategory));
  let main = settle(policy, out.tier, realCategory(out.category));
  // A handoff tier needs a category to route to: the runner up's, if it is also a handoff, otherwise a person.
  if (tierRank(main.tier) >= tierRank("R3") && !main.category) {
    const fromAlt = alternative && tierRank(alternative.tier) >= tierRank("R3") ? alternative.category : undefined;
    main = { tier: main.tier, category: fromAlt ?? UNCLASSIFIED_CATEGORY };
  }
  const decision: RiskDecision = {
    ...main,
    confidence: out.confidence,
    decidedBy: "model",
    expedited: main.category === "appeal" && (out.expedited || soundsExpedited(text, policy)),
  };
  if (alternative) decision.alternative = alternative;
  return decision;
}

/**
 * Asks the model for the question's risk tier (spec 7.17a), with the trace step that records how it went.
 * Never throws for a model failure (schema, parse or upstream): without a rule hit the call is retried once,
 * and if it still fails the result is an R3 person handoff (category "unclassified") with `classifierError`
 * set and an error step. With a rule hit there is no retry, since the rule decides the tier anyway. The daily
 * AI cap error is passed to the caller, which decides what to do.
 */
export async function classifyRiskTraced(
  text: string,
  policy: RiskPolicy,
  wsId: string,
  options: { rule?: RiskDecision | null } = {},
): Promise<{ decision: RiskDecision; step: TraceStep }> {
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const attempts = options.rule ? 1 : MAX_ATTEMPTS;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const { data } = await getAi().generate({
        system: riskSystem(policy),
        user: riskUser(text),
        schema: riskSchema(policy),
        temperature: 0,
        wsId,
      });
      const decision = toDecision(text, policy, data);
      const what = decision.category ? `${decision.tier} ${decision.category}` : decision.tier;
      const retried = attempt > 1 ? " after one retry" : "";
      return {
        decision,
        step: {
          name: "risk.classify",
          startedAt,
          ms: Date.now() - t0,
          status: "ok",
          detail: `The classifier (${RISK_PROMPT_VERSION}) chose ${what}${retried}.`,
          scores: { confidence: decision.confidence },
        },
      };
    } catch (e) {
      if (e instanceof AiCapError) throw e;
      console.error("Risk classifier failed", e instanceof Error ? e.name : "error", `attempt ${attempt}`);
    }
  }
  return {
    decision: {
      tier: CLASSIFIER_FALLBACK_TIER,
      category: UNCLASSIFIED_CATEGORY,
      confidence: 0,
      decidedBy: "model",
      expedited: false,
      classifierError: true,
    },
    step: {
      name: "risk.classify",
      startedAt,
      ms: Date.now() - t0,
      status: "error",
      detail: `The risk classifier was unavailable, so the question goes to a person (${CLASSIFIER_FALLBACK_TIER} ${UNCLASSIFIED_CATEGORY}) unless a rule match applies.`,
    },
  };
}

export async function classifyRisk(
  text: string,
  policy: RiskPolicy,
  wsId: string,
  options: { rule?: RiskDecision | null } = {},
): Promise<RiskDecision> {
  return (await classifyRiskTraced(text, policy, wsId, options)).decision;
}
