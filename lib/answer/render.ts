import type { Published, TaskBody } from "@/lib/domain/schemas";
import { hashVerbatim } from "@/lib/guardrails/verbatim";
import type { z } from "zod";

type PublishedCopy = z.infer<typeof Published>;
/** The fields of a unit that rendering reads: its id and its published serving copy, nothing else. */
export type ServingUnit = { id: string; published: PublishedCopy | null };

export type RenderedScript = {
  unitId: string;
  version: number;
  title: string;
  usage: "opening" | "closing" | "disclaimer";
  lines: string[];
  verbatim: true;
};

export type RenderedTask = {
  unitId: string;
  version: number;
  title: string;
  trigger: string;
  inputs: TaskBody["inputs"];
  steps: TaskBody["steps"];
};

export type ScriptRender =
  | { ok: true; script: RenderedScript }
  | { ok: false; reason: "missing_script" | "verbatim_hash_mismatch" | "not_a_script" };

/**
 * Renders a governed script word for word from its published copy (spec 7.11). The lines are hashed with the
 * verbatim normalizer and must equal the approved hash on the published copy (and on the body, when both are
 * present); otherwise the script is withheld. The text is never changed.
 */
export function renderScript(unit: ServingUnit | undefined | null): ScriptRender {
  const p = unit?.published;
  if (!unit || !p) return { ok: false, reason: "missing_script" };
  if (p.body.type !== "script") return { ok: false, reason: "not_a_script" };
  const lines = p.body.lines.map((l) => l.text);
  const approved = p.approvedTextHash ?? p.body.approvedTextHash;
  const hashes = [p.approvedTextHash, p.body.approvedTextHash].filter((h): h is string => !!h);
  if (!approved || lines.length === 0 || hashes.some((h) => h !== hashVerbatim(lines))) {
    return { ok: false, reason: "verbatim_hash_mismatch" };
  }
  return { ok: true, script: { unitId: unit.id, version: p.version, title: p.title, usage: p.body.usage, lines, verbatim: true } };
}

/** A guided task from its published copy, or null when the unit is not a published task. */
export function renderTask(unit: ServingUnit | undefined | null): RenderedTask | null {
  const p = unit?.published;
  if (!unit || !p || p.body.type !== "task") return null;
  return { unitId: unit.id, version: p.version, title: p.title, trigger: p.body.trigger, inputs: p.body.inputs, steps: p.body.steps };
}

/** Hyphen, the Unicode hyphens and dashes (U+2010 to U+2015) and the minus sign. */
const DASHES = /[-‐-―−]/g;
const D = "[-\\u2010-\\u2015\\u2212]";
const AMOUNT = "\\$\\d[\\d,]*(?:\\.\\d+)?";
const NUMBER = "\\d[\\d,]*(?:\\.\\d+)?";
const spaced = (m: string) => m.replace(DASHES, " ");

/** Phone numbers (555-0100, 800-555-0100, (800) 555-0100, 1-800-555-0100, 1-800-MEDICARE) and ISO dates. */
const PHONE_OR_DATE = new RegExp(
  [
    `\\b1${D}8\\d\\d${D}[A-Z][A-Z0-9]*(?:${D}[A-Z0-9]+)*\\b`,
    `(?:\\b1${D})?(?:\\(\\d{3}\\)\\s?|\\b\\d{3}${D})?\\b\\d{3}${D}\\d{4}\\b`,
    `\\b\\d{4}${D}\\d{2}${D}\\d{2}\\b`,
  ].join("|"),
  "g",
);
/** A range between numbers of the same form. Unspaced: amounts, percentages or plain numbers ($0–$10, $10-20,
 * 10%-20%, 10-20%, 2-3). Spaced: only two amounts or two percentages ($0 – $10). */
const RANGES: RegExp[] = [
  new RegExp(`(${AMOUNT})${D}(?=\\$?\\d)`, "g"),
  new RegExp(`(${NUMBER}%?)${D}(?=${NUMBER}%)`, "g"),
  new RegExp(`(?<![$\\d.,])(${NUMBER})${D}(?=${NUMBER}(?![\\d%]))`, "g"),
  new RegExp(`(${AMOUNT})\\s+${D}\\s+(?=\\$\\d)`, "g"),
  new RegExp(`(${NUMBER}%)\\s+${D}\\s+(?=${NUMBER}%)`, "g"),
];

/**
 * Removes hyphens and dashes from generated answer text, so model output follows the product copy rule
 * (decision log), without changing what a number means. In order: phone numbers and ISO dates keep their parts
 * with spaces (555 0100, 1 800 MEDICARE, 2026 11 30); a range between numbers of the same form becomes "to"
 * ($0 to $10, 2 to 3, 10% to 20%); any other spaced or long dash becomes a comma (Tier 2, $10 copay; Step 3,
 * 2 forms); any other hyphen becomes a space. No hyphen or dash is left. Never applied to verbatim scripts.
 */
export function normalizeDashes(text: string): string {
  let out = text.replace(PHONE_OR_DATE, spaced);
  for (const r of RANGES) out = out.replace(r, "$1 to ");
  return out
    .replace(/\s*[–-―]\s*/g, ", ")
    .replace(/\s+[-‐‑−]\s+/g, ", ")
    .replace(DASHES, " ")
    .replace(/,\s*,/g, ",")
    .replace(/,\s*([.!?])/g, "$1")
    .replace(/^\s*,\s*/, "")
    .replace(/ {2,}/g, " ")
    .trim();
}

/** Word count, recorded on the trace; the prompt sets the limit and nothing is cut. */
export const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;
