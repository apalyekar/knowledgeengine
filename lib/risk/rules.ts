import type { RiskPolicy } from "@/lib/domain/schemas";
import { tierRank, type RiskDecision } from "./decide";

export type { RiskDecision, Tier } from "./decide";

const APOSTROPHES = /['\u2019\u2018\u201B\u02BC\u02BB`\u00B4\u2032]/g;
/** Zero width and other format characters, and the soft hyphen, which would otherwise split a word. */
const FORMAT_CHARS = /[\p{Cf}\u00AD]/gu;

/** Contractions written without an apostrophe, mapped to the same words as their spelled out form. */
const WORD_FORMS: Record<string, string> = {
  cannot: "can not",
  cant: "can not",
  dont: "do not",
  doesnt: "does not",
  didnt: "did not",
  isnt: "is not",
  wont: "will not",
  im: "i am",
  wanna: "want to",
};

/**
 * Text as phrase matching sees it: zero width and format characters removed, lower case, no accents, apostrophes of any kind treated alike, English
 * negative contractions spelled out ("don't", "dont" and "do not" are the same), punctuation as spaces and
 * single spaces between words. Phrases and questions both go through this, so a phrase matches whole words
 * wherever they appear.
 */
export function normalizeForMatch(text: string): string {
  const words = text
    .replace(FORMAT_CHARS, "")
    .replace(APOSTROPHES, "'")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\bcan't\b/g, "can not")
    .replace(/\bwon't\b/g, "will not")
    .replace(/n't\b/g, " not")
    .replace(/'/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
  return words.map((w) => WORD_FORMS[w] ?? w).join(" ");
}

type CompiledCombination = { raw: string; groups: string[][][]; window: number; unless: string[][] };

/** How far after a combination match a cancel phrase may start: the next word or the one after it. */
export const UNLESS_LOOKAHEAD = 2;
type CompiledRule = {
  tier: RiskDecision["tier"];
  category: string;
  language: string;
  phrases: { raw: string; norm: string }[];
  wholeMessages: { raw: string; norm: string }[];
  combinations: CompiledCombination[];
};

/** Default span, in words, that every group of a combination must fit in. */
export const DEFAULT_COMBINATION_WINDOW = 6;

const words = (text: string) => normalizeForMatch(text).split(" ").filter(Boolean);
type Compiled = { rules: CompiledRule[]; expedited: string[] };

// Policies are immutable once loaded, so their normalized phrases are kept with the policy object.
const compiled = new WeakMap<RiskPolicy, Compiled>();

function compile(policy: RiskPolicy): Compiled {
  let hit = compiled.get(policy);
  if (!hit) {
    hit = {
      rules: policy.rules.map((r) => ({
        tier: r.tier,
        category: r.category,
        language: r.language,
        phrases: r.phrases.map((raw) => ({ raw, norm: normalizeForMatch(raw) })).filter((p) => p.norm !== ""),
        wholeMessages: (r.wholeMessages ?? []).map((raw) => ({ raw, norm: courtesyStripped(normalizeForMatch(raw)) })).filter((p) => p.norm !== ""),
        combinations: (r.combinations ?? []).map((c) => ({
          raw: c.groups.map((g) => g[0]).join(" + "),
          groups: c.groups.map((g) => g.map(words).filter((alt) => alt.length > 0)),
          window: c.window ?? DEFAULT_COMBINATION_WINDOW,
          unless: (c.unlessFollowedBy ?? []).map(words).filter((w) => w.length > 0),
        })),
      })),
      expedited: (policy.categoryMap.appeal?.expeditedPhrases ?? []).map(normalizeForMatch).filter(Boolean),
    };
    compiled.set(policy, hit);
  }
  return hit;
}

const contains = (paddedText: string, norm: string) => paddedText.includes(` ${norm} `);

/** Courtesy words at either end of a message, which do not change what a whole message asks for. */
const COURTESY = ["please", "pls", "plz", "thanks", "thank you", "por favor", "gracias", "hi", "hello", "hola"].map((c) => c.split(" "));

/**
 * A normalized message without courtesy words at either end, so "Human, please" and "por favor, una persona"
 * read as "human" and "una persona" for whole message phrases.
 */
export function courtesyStripped(normalized: string): string {
  const tokens = normalized.split(" ").filter(Boolean);
  let changed = true;
  while (changed && tokens.length) {
    changed = false;
    for (const c of COURTESY) {
      if (tokens.length > c.length && c.every((w, j) => tokens[j] === w)) {
        tokens.splice(0, c.length);
        changed = true;
      }
      if (tokens.length > c.length && c.every((w, j) => tokens[tokens.length - c.length + j] === w)) {
        tokens.splice(tokens.length - c.length, c.length);
        changed = true;
      }
    }
  }
  return tokens.join(" ");
}

/** True when one of the cancel phrases starts within the lookahead after position `end`. */
function cancelled(tokens: string[], end: number, unless: string[][]): boolean {
  for (let offset = 1; offset <= UNLESS_LOOKAHEAD; offset++) {
    const start = end + offset;
    if (unless.some((p) => p.every((w, j) => tokens[start + j] === w))) return true;
  }
  return false;
}

/** Start and end word positions of every occurrence of a word sequence in the text. */
function occurrences(tokens: string[], alt: string[]): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i + alt.length <= tokens.length; i++) {
    if (alt.every((w, j) => tokens[i + j] === w)) out.push([i, i + alt.length - 1]);
  }
  return out;
}

/**
 * True when one alternative from every group occurs, without overlapping, within `window` words from the first
 * matched word to the last, and no `unless` phrase (one or more words) starts within the next UNLESS_LOOKAHEAD
 * words after the match, so "passed out my forms" is cancelled by "forms" while "passed out a minute ago" is not.
 */
export function matchesCombination(tokens: string[], c: CompiledCombination): boolean {
  const spans = c.groups.map((group) => group.flatMap((alt) => occurrences(tokens, alt)));
  if (spans.some((s) => s.length === 0)) return false;
  const pick = (g: number, min: number, max: number, used: [number, number][]): boolean => {
    if (g === spans.length) return max - min + 1 <= c.window && !cancelled(tokens, max, c.unless);
    for (const [a, b] of spans[g]) {
      if (used.some(([x, y]) => a <= y && x <= b)) continue;
      const lo = Math.min(min, a);
      const hi = Math.max(max, b);
      if (hi - lo + 1 > c.window) continue;
      if (pick(g + 1, lo, hi, [...used, [a, b]])) return true;
    }
    return false;
  };
  return pick(0, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, []);
}

/** True when the text says waiting could harm the member's health (the appeal's expedited phrases). */
export function soundsExpedited(text: string, policy: RiskPolicy): boolean {
  const padded = ` ${normalizeForMatch(text)} `;
  return compile(policy).expedited.some((p) => contains(padded, p));
}

/**
 * The deterministic rule floor (spec 7.17a). Every rule in every language is checked, so a crisis phrase is
 * caught whatever language the session uses. The highest tier wins; between rules of the same tier, a rule in
 * the asked language wins, then the policy's order. Returns null when no phrase matches.
 */
export function ruleTier(text: string, policy: RiskPolicy, language: "en" | "es"): RiskDecision | null {
  const normalized = normalizeForMatch(text);
  if (!normalized) return null;
  const padded = ` ${normalized} `;
  const tokens = normalized.split(" ");
  const whole = courtesyStripped(normalized);
  let best: { rule: CompiledRule; phrase: string } | null = null;
  for (const rule of compile(policy).rules) {
    if (best) {
      const diff = tierRank(rule.tier) - tierRank(best.rule.tier);
      if (diff < 0) continue;
      if (diff === 0 && (best.rule.language === language || rule.language !== language)) continue;
    }
    const phrase =
      rule.phrases.find((p) => contains(padded, p.norm))?.raw ??
      rule.wholeMessages.find((p) => p.norm === whole)?.raw ??
      rule.combinations.find((c) => matchesCombination(tokens, c))?.raw;
    if (phrase) best = { rule, phrase };
  }
  if (!best) return null;
  const { rule, phrase } = best;
  return {
    tier: rule.tier,
    category: rule.category,
    confidence: 1,
    decidedBy: "rule",
    ruleId: `${rule.category}/${rule.language}/${phrase}`,
    expedited: rule.category === "appeal" && soundsExpedited(text, policy),
  };
}
