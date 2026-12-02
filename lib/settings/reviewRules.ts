import { z } from "zod";
import { businessDateOf, endOfBusinessDay } from "./businessDate";

/**
 * Review date rules: the default review period per unit type, and what happens when a review date passes. No
 * store access, so the Settings form and the unit editor can use it in the browser.
 */

export const UNIT_TYPES = ["article", "task", "script"] as const;
export type ReviewUnitType = (typeof UNIT_TYPES)[number];

export const REVIEW_PERIOD_CHOICES = [3, 6, 12, 24] as const;
export const GRACE_DAY_CHOICES = [0, 7, 14, 30] as const;
export const OVERDUE_ACTIONS = ["flag", "offline_after_grace"] as const;
export type ReviewPeriod = (typeof REVIEW_PERIOD_CHOICES)[number];
export type GraceDays = (typeof GRACE_DAY_CHOICES)[number];
export type OverdueAction = (typeof OVERDUE_ACTIONS)[number];

/** A unit is "due soon" when its review or expiry date is this close. */
export const DUE_SOON_DAYS = 30;
export const DAY_MS = 86_400_000;

const Period = z.union([z.literal(3), z.literal(6), z.literal(12), z.literal(24)]);
const Grace = z.union([z.literal(0), z.literal(7), z.literal(14), z.literal(30)]);
const Action = z.enum(OVERDUE_ACTIONS);
const perType = <T extends z.ZodType>(t: T) => z.object({ article: t, task: t, script: t }).strict();

/** What the Admin saves from the Settings screen. */
export const ReviewRulesInput = z
  .object({
    periodMonths: perType(Period),
    onOverdue: perType(Action),
    graceDays: Grace,
  })
  .strict();
export type ReviewRules = z.infer<typeof ReviewRulesInput>;

/** The stored document: the rules plus a version that goes up by one on every saved change, and who saved it. */
export type ReviewSettings = ReviewRules & { version: number; updatedAt: string | null; updatedBy: string | null };

export const DEFAULT_REVIEW_RULES: ReviewRules = {
  periodMonths: { article: 12, task: 12, script: 12 },
  onOverdue: { article: "flag", task: "flag", script: "flag" },
  graceDays: 14,
};

export const DEFAULT_REVIEW_SETTINGS: ReviewSettings = { ...DEFAULT_REVIEW_RULES, version: 1, updatedAt: null, updatedBy: null };

/**
 * Reads a stored document field by field: a missing or unknown value falls back to its default, so a damaged
 * document never stops answers and never takes anything offline that the defaults would keep serving.
 */
export function normalizeReviewSettings(raw: unknown): ReviewSettings {
  const doc = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const pick = <T>(schema: z.ZodType<T>, value: unknown, fallback: T): T => {
    const r = schema.safeParse(value);
    return r.success ? r.data : fallback;
  };
  const period = (doc.periodMonths ?? {}) as Record<string, unknown>;
  const overdue = (doc.onOverdue ?? {}) as Record<string, unknown>;
  const d = DEFAULT_REVIEW_RULES;
  return {
    periodMonths: {
      article: pick(Period, period.article, d.periodMonths.article),
      task: pick(Period, period.task, d.periodMonths.task),
      script: pick(Period, period.script, d.periodMonths.script),
    },
    onOverdue: {
      article: pick(Action, overdue.article, d.onOverdue.article),
      task: pick(Action, overdue.task, d.onOverdue.task),
      script: pick(Action, overdue.script, d.onOverdue.script),
    },
    graceDays: pick(Grace, doc.graceDays, d.graceDays),
    version: typeof doc.version === "number" && Number.isInteger(doc.version) && doc.version > 0 ? doc.version : 1,
    updatedAt: typeof doc.updatedAt === "string" ? doc.updatedAt : null,
    updatedBy: typeof doc.updatedBy === "string" ? doc.updatedBy : null,
  };
}

/** Only the rules, without the version fields. */
export const rulesOf = (s: ReviewRules): ReviewRules => ({
  periodMonths: { ...s.periodMonths },
  onOverdue: { ...s.onOverdue },
  graceDays: s.graceDays,
});

/** Calendar months later, in UTC. A day that the target month lacks (31 January plus one month) becomes its last day. */
export function addMonths(from: Date, months: number): Date {
  const y = from.getUTCFullYear();
  const m = from.getUTCMonth() + months;
  const target = new Date(Date.UTC(y, m, 1, from.getUTCHours(), from.getUTCMinutes(), from.getUTCSeconds(), from.getUTCMilliseconds()));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(from.getUTCDate(), lastDay));
  return target;
}

/**
 * The review date a new or renewed unit of this type gets: today plus the type's default period, as a calendar
 * date in the business time zone (stored as the end of that day).
 */
export function defaultReviewBy(type: ReviewUnitType, rules: Pick<ReviewRules, "periodMonths">, now: Date = new Date()): string {
  const [y, m, d] = businessDateOf(now).split("-").map(Number);
  const later = addMonths(new Date(Date.UTC(y, m - 1, d)), rules.periodMonths[type]);
  return endOfBusinessDay(later.toISOString().slice(0, 10));
}
