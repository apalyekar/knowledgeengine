import type { DuplicateEvidence } from "@/lib/checks/duplicates";
import { CHECK_LABELS } from "@/lib/copy/checks";
import type { CheckResult } from "@/lib/domain/schemas";

export type CheckKey = keyof typeof CHECK_LABELS;
export const CHECK_ORDER = Object.keys(CHECK_LABELS) as CheckKey[];

/** What the Studio shows for one check result. Raw evidence strings are never shown. */
export type PresentedCheck = {
  check: string;
  label: string;
  status: CheckResult["status"];
  detail: string;
  /** Titles of the linked sources (source of record check). */
  sources?: string[];
  /** A flagged duplicate pair, for the side by side view and the merge panel. */
  duplicate?: DuplicateEvidence & { otherTitle: string };
};

export function parseDuplicateEvidence(evidence: string | undefined): DuplicateEvidence | null {
  if (!evidence) return null;
  try {
    const ev = JSON.parse(evidence) as Partial<DuplicateEvidence>;
    if (typeof ev.otherUnitId !== "string" || !ev.diff || typeof ev.diff.a !== "string" || typeof ev.diff.b !== "string") {
      return null;
    }
    return ev as DuplicateEvidence;
  } catch {
    return null;
  }
}

/**
 * Turns a saved check result into display data. Evidence holds ids and slugs (for example source ids such
 * as rx-pricing), so it is mapped to titles here and never rendered as is.
 */
export function presentCheck(
  r: CheckResult,
  titles: { sources: Record<string, string>; units: Record<string, string> },
): PresentedCheck {
  const label = (CHECK_LABELS as Record<string, string>)[r.check] ?? r.check;
  const out: PresentedCheck = { check: r.check, label, status: r.status, detail: r.detail };
  if (r.check === "sourceOfRecord" && r.evidence) {
    const names = r.evidence
      .split(",")
      .map((id) => titles.sources[id.trim()])
      .filter((t): t is string => Boolean(t));
    if (names.length) out.sources = [...new Set(names)];
  }
  if (r.check === "duplicates" && r.status !== "pass") {
    const ev = parseDuplicateEvidence(r.evidence);
    if (ev) out.duplicate = { ...ev, otherTitle: titles.units[ev.otherUnitId] ?? "" };
  }
  return out;
}

/** Results in the standard check order, unknown checks last. */
export function orderChecks<T extends { check: string }>(results: readonly T[]): T[] {
  const rank = (c: string) => {
    const i = CHECK_ORDER.indexOf(c as CheckKey);
    return i < 0 ? CHECK_ORDER.length : i;
  };
  return [...results].sort((a, b) => rank(a.check) - rank(b.check));
}
