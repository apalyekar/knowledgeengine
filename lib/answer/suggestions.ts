import type { Intent, Kb, RiskPolicy } from "@/lib/domain/schemas";
import { unitText } from "@/lib/checks/text";
import { bm25Terms } from "@/lib/retrieval/bm25";
import type { UnitWithId } from "@/lib/retrieval/cache";
import { tierRank } from "@/lib/risk/decide";
import { ruleTier } from "@/lib/risk/rules";
import { detectLanguage } from "./language";

/** A topic the member or advocate can tap after a decline: an approved piece's title and the question it sends. */
export type Suggestion = { label: string; question: string };

/** At most this many topics are offered with one decline. */
export const MAX_SUGGESTIONS = 4;

type Lang = "en" | "es";

const KB_BY_DOMAIN: Record<string, Kb> = { pharmacy: "pharmacy", "member services": "member_services" };
const kbOfIntent = (i: Intent): Kb | undefined => KB_BY_DOMAIN[i.domain.trim().toLowerCase().replace(/[_-]+/g, " ")];

/**
 * Piece types a channel can be pointed at: members only at articles (guided tasks are staff procedures and
 * scripts are read by the engine itself), advocates at articles and guided tasks.
 */
const TYPES: Record<"member" | "advocate", ReadonlySet<string>> = {
  member: new Set(["article"]),
  advocate: new Set(["article", "task"]),
};

/**
 * Up to four topics to offer after a decline, built only from approved content (no model call, no generated
 * text). Each comes from an intent in the taxonomy that has an approved, live, retrievable piece of a type the
 * channel may see, in the asked language: the label is that piece's published title and the question is the
 * intent's example question in that language that shares the most words with it. Intents with such an example
 * question come first; without one the title itself is sent. An example question that the policy phrases would hand to a person (a required
 * process or urgent safety) is never offered. Topics alternate between knowledge bases, starting with `preferKb`
 * when the router chose one, so a member sees pharmacy and member services topics alike. Deterministic: the
 * same content gives the same topics in the same order.
 */
export function buildSuggestions(input: {
  intents: (Intent & { id: string })[];
  units: UnitWithId[];
  language: Lang;
  channel: "member" | "advocate";
  policy: RiskPolicy;
  preferKb?: Kb | null;
  /** How many to return; four by default. */
  max?: number;
  /** Only intents with an example question in the language, never a title sent as a question. */
  examplesOnly?: boolean;
}): Suggestion[] {
  const { intents, units, language, channel, policy } = input;
  const max = input.max ?? MAX_SUGGESTIONS;
  const types = TYPES[channel];
  const live = units
    .filter((u) => u.language === language && u.retrievable && !u.offline && u.status !== "retired" && u.published && types.has(u.published.body.type))
    .sort((a, b) => a.id.localeCompare(b.id));
  const safe = (q: string) => {
    const rule = ruleTier(q, policy, language);
    return !rule || tierRank(rule.tier) < tierRank("R3");
  };

  type Candidate = { kb: Kb; unitId: string; suggestion: Suggestion; example: boolean };
  const candidates: Candidate[] = [];
  for (const intent of intents) {
    const kb = kbOfIntent(intent);
    if (!kb) continue;
    const pieces = live.filter((u) => u.kb === kb && u.intentIds.includes(intent.id) && u.published!.title.trim());
    if (pieces.length === 0) continue;
    const examples = intent.exampleQuestions.map((q) => q.trim()).filter((q) => q && detectLanguage(q) === language && safe(q));
    // The piece and example question that share the most words, so the title shown matches the question sent.
    let best: { unit: UnitWithId; example: string; score: number } | null = null;
    for (const unit of pieces) {
      const title = new Set(bm25Terms(unit.published!.title));
      const text = new Set(bm25Terms(unitText(unit.published!)));
      for (const example of examples) {
        const terms = new Set(bm25Terms(example));
        const score = [...terms].reduce((n, t) => n + (title.has(t) ? 2 : 0) + (text.has(t) ? 1 : 0), 0);
        if (score > 0 && (!best || score > best.score)) best = { unit, example, score };
      }
    }
    const unit = best?.unit ?? pieces[0];
    const label = unit.published!.title.trim();
    if (!best && !safe(label)) continue;
    candidates.push({ kb, unitId: unit.id, suggestion: { label, question: best?.example ?? label }, example: !!best });
  }

  // Intents with an example question first, keeping taxonomy order within each group.
  const ordered = [...candidates.filter((c) => c.example), ...(input.examplesOnly ? [] : candidates.filter((c) => !c.example))];
  const kbs: Kb[] = input.preferKb === "member_services" ? ["member_services", "pharmacy"] : ["pharmacy", "member_services"];
  const queues = kbs.map((kb) => ordered.filter((c) => c.kb === kb));
  const out: Suggestion[] = [];
  const seenUnits = new Set<string>();
  const seenQuestions = new Set<string>();
  const seenLabels = new Set<string>();
  while (out.length < max && queues.some((q) => q.length)) {
    for (const queue of queues) {
      if (out.length >= max) break;
      while (queue.length) {
        const c = queue.shift()!;
        const q = c.suggestion.question.toLowerCase();
        const l = c.suggestion.label.toLowerCase();
        if (seenUnits.has(c.unitId) || seenQuestions.has(q) || seenLabels.has(l)) continue;
        seenUnits.add(c.unitId);
        seenQuestions.add(q);
        seenLabels.add(l);
        out.push(c.suggestion);
        break;
      }
    }
  }
  return out;
}

/** How many example questions the chat and the advocate view show. */
export const MAX_EXAMPLES = 6;

/**
 * Example questions for an empty chat and the advocate view, from the same approved content as the topics above
 * (lib/answer/suggestions.ts): taxonomy example questions of intents with an approved, live, retrievable piece in
 * the language, never one the policy phrases hand to a person. The label is the question itself. Advocates, who
 * handle required processes, also get one example that the policy hands to a person, when its approved script is
 * live in the language (for example an appeal question). Deterministic, so the list is stable across reloads.
 */
export function buildExamples(input: {
  intents: (Intent & { id: string })[];
  units: UnitWithId[];
  language: Lang;
  channel: "member" | "advocate";
  policy: RiskPolicy;
}): Suggestion[] {
  const { intents, units, language, channel, policy } = input;
  const handoff = channel === "advocate" ? handoffExample(intents, units, language, policy) : null;
  const max = handoff ? MAX_EXAMPLES - 1 : MAX_EXAMPLES;
  const answered = buildSuggestions({ ...input, max, examplesOnly: true }).map((s) => ({ label: s.question, question: s.question }));
  return handoff ? [...answered, handoff] : answered;
}

/** The first taxonomy example question the policy phrases send to a required process whose approved script is live. */
function handoffExample(intents: (Intent & { id: string })[], units: UnitWithId[], language: Lang, policy: RiskPolicy): Suggestion | null {
  const liveScript = (id: string) => {
    const base = units.find((u) => u.id === id);
    return units.some(
      (u) => (u.id === id || (base && u.variantGroupId === base.variantGroupId)) && u.language === language && u.retrievable && !u.offline && u.published?.body.type === "script",
    );
  };
  for (const intent of intents) {
    for (const q of intent.exampleQuestions.map((x) => x.trim())) {
      if (!q || detectLanguage(q) !== language) continue;
      const rule = ruleTier(q, policy, language);
      if (rule?.tier !== "R3" || !rule.category || rule.category === "contact_request") continue;
      const route = policy.categoryMap[rule.category];
      if (route && liveScript(route.scriptUnitId)) return { label: q, question: q };
    }
  }
  return null;
}
