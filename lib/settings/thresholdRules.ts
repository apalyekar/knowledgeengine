import { z } from "zod";
import { PLATFORM_COPY } from "@/lib/copy/platform";
import type { Thresholds } from "@/lib/domain/schemas";

/** Threshold defaults, bounds and validation. No store access, so the Settings form can use it in the browser. */

export const DEFAULT_THRESHOLDS: Thresholds = {
  retrievalMin: 0.35,
  groundingMin: 0.6,
  duplicateCosine: 0.95,
  nearDuplicateCosine: 0.88,
  classificationMinConfidence: 0.7,
};

export type ThresholdKey = keyof Thresholds;
export const THRESHOLD_KEYS = Object.keys(DEFAULT_THRESHOLDS) as ThresholdKey[];

/**
 * Sensible bounds for the thresholds editor. Outside these the engine would answer from almost anything,
 * decline almost everything, or flag every pair of pieces as duplicates. The search and grounding floors keep
 * partly supported answers on regulated questions from going out (spec 7.17a).
 */
export const THRESHOLD_BOUNDS: Record<ThresholdKey, { min: number; max: number }> = {
  retrievalMin: { min: 0.2, max: 0.95 },
  groundingMin: { min: 0.5, max: 0.99 },
  duplicateCosine: { min: 0.8, max: 0.999 },
  nearDuplicateCosine: { min: 0.7, max: 0.99 },
  classificationMinConfidence: { min: 0.5, max: 0.99 },
};

/** Thresholds where a lower value lets more through: weaker search matches, weaker grounding, less sure classification. */
export const LOOSER_WHEN_LOWER: readonly ThresholdKey[] = ["retrievalMin", "groundingMin", "classificationMinConfidence"];

/** The values that would loosen a safeguard below its default, so the editor asks to confirm before saving. */
export function belowDefault(values: Partial<Record<ThresholdKey, number>>): ThresholdKey[] {
  return LOOSER_WHEN_LOWER.filter((k) => typeof values[k] === "number" && (values[k] as number) < DEFAULT_THRESHOLDS[k]);
}

/**
 * Brings every value inside its bounds, and the near duplicate similarity below the duplicate similarity. Applied
 * on every read, so a value stored before the bounds changed (or written around the editor) never loosens the engine.
 */
export function clampThresholds(t: Thresholds): Thresholds {
  const out = { ...t };
  for (const key of THRESHOLD_KEYS) {
    const { min, max } = THRESHOLD_BOUNDS[key];
    const v = Number.isFinite(out[key]) ? out[key] : DEFAULT_THRESHOLDS[key];
    out[key] = Math.min(max, Math.max(min, v));
  }
  if (out.nearDuplicateCosine >= out.duplicateCosine) {
    out.nearDuplicateCosine = Math.max(THRESHOLD_BOUNDS.nearDuplicateCosine.min, Math.min(DEFAULT_THRESHOLDS.nearDuplicateCosine, out.duplicateCosine - 0.01));
  }
  return out;
}

export const ThresholdsInput = z.object(
  Object.fromEntries(THRESHOLD_KEYS.map((k) => [k, z.number().finite()])) as Record<ThresholdKey, z.ZodNumber>,
).strict();

/** Checks a full set of thresholds against the bounds. Returns the first problem as user facing copy, or null. */
export function thresholdsProblem(input: unknown): string | null {
  const parsed = ThresholdsInput.safeParse(input);
  if (!parsed.success) return PLATFORM_COPY.settings.invalid;
  for (const key of THRESHOLD_KEYS) {
    const { min, max } = THRESHOLD_BOUNDS[key];
    const value = parsed.data[key];
    if (value < min || value > max) return PLATFORM_COPY.settings.outOfRange(PLATFORM_COPY.settings.fields[key].label, min, max);
  }
  if (parsed.data.nearDuplicateCosine >= parsed.data.duplicateCosine) return PLATFORM_COPY.settings.nearAboveDuplicate;
  return null;
}
