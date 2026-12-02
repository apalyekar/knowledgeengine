/** Risk tiers from spec 7.17a, lowest to highest. */
export const TIERS = ["R0", "R1", "R2", "R3", "R4"] as const;
export type Tier = (typeof TIERS)[number];

/** Below this model confidence, a runner up tier that is higher wins (spec 7.17a). */
export const MIN_MODEL_CONFIDENCE = 0.7;

export type RiskDecision = {
  tier: Tier;
  category?: string;
  confidence: number;
  decidedBy: "rule" | "model";
  /** The rule that matched, as `category/language/phrase`. Rule decisions only. */
  ruleId?: string;
  /** An appeal where the member says waiting could seriously harm their health. Only ever true for "appeal". */
  expedited: boolean;
  /** The model's second choice. Used when its confidence is below MIN_MODEL_CONFIDENCE. */
  alternative?: { tier: Tier; category?: string };
  /** The classifier could not be used, so the model side is the conservative fallback, not a judgement. */
  classifierError?: boolean;
};

export const tierRank = (t: Tier): number => TIERS.indexOf(t);
export const higherTier = (a: Tier, b: Tier): Tier => (tierRank(a) >= tierRank(b) ? a : b);

/** The model's decision after the low confidence rule: a higher runner up wins when confidence is below 0.7. */
function effectiveModel(model: RiskDecision): RiskDecision {
  const alt = model.alternative;
  if (model.confidence < MIN_MODEL_CONFIDENCE && alt && tierRank(alt.tier) > tierRank(model.tier)) {
    return { ...model, tier: alt.tier, category: alt.category };
  }
  return model;
}

/**
 * Combines the rule floor with the model (spec 7.17a, acceptance 22e). The higher tier wins; on a tie the rule
 * is kept, so the trace names the rule, except that a contact request rule gives way to another required process
 * the model names (decision log). The model can raise the tier but never lower it. An appeal is
 * expedited when either side that chose "appeal" found the member says waiting could harm their health.
 */
/** A request to reach Member Services: matched by policy phrases only, and never allowed to hide another process. */
export const CONTACT_CATEGORY = "contact_request";

/**
 * Whether the model names another required process (or urgent safety) for a question the rules only read as a
 * request to reach a person, as in "I want to talk to someone about whether I should stop my blood thinner".
 * A classifier failure or an unclassified result never counts.
 */
function namesOtherProcess(rule: RiskDecision | null, m: RiskDecision, model: RiskDecision): boolean {
  return (
    rule?.category === CONTACT_CATEGORY &&
    !model.classifierError &&
    !!m.category &&
    m.category !== CONTACT_CATEGORY &&
    m.category !== "unclassified" &&
    m.category !== "none" &&
    tierRank(m.tier) >= tierRank("R3")
  );
}

export function decideRisk(rule: RiskDecision | null, model: RiskDecision): RiskDecision {
  const m = effectiveModel(model);
  // A contact request never masks another process: the model's required process (or R4) wins the tie.
  const winner: RiskDecision = rule && tierRank(rule.tier) >= tierRank(m.tier) && !namesOtherProcess(rule, m, model) ? rule : m;
  const appeal = winner.category === "appeal";
  const expedited =
    appeal && [rule, m].some((d) => d !== null && d.category === "appeal" && d.expedited);
  const result: RiskDecision = {
    tier: winner.tier,
    confidence: winner.confidence,
    decidedBy: winner.decidedBy,
    expedited,
  };
  if (winner.category !== undefined) result.category = winner.category;
  if (winner.decidedBy === "rule" && winner.ruleId) result.ruleId = winner.ruleId;
  if (model.classifierError) result.classifierError = true;
  return result;
}
