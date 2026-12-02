import { getAi } from "@/lib/ai/ai";
import { CHECK_COPY } from "@/lib/copy/checks";
import { getStore } from "@/lib/db/store";
import { ws } from "@/lib/db/paths";
import type { Thresholds, Unit } from "@/lib/domain/schemas";
import { DUPLICATE_SYSTEM, DuplicateDifferenceSchema, duplicateUser } from "@/lib/prompts/duplicate";
import { outcome, type CheckOutcome, type UnitWithId } from "./types";
import { unitText } from "./text";

const COMPARED = new Set<Unit["status"]>(["draft", "in_review", "changes_requested", "approved"]);
const CANDIDATES = 12;
const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

export type DuplicateEvidence = {
  otherUnitId: string;
  cosine: number;
  kind: "duplicate" | "near_duplicate";
  difference: "wording_only" | "conflicting_facts";
  diff: { a: string; b: string };
};

/**
 * Compares against units in the same workspace, knowledge base and language that are published or in
 * flight. The unit itself and its own language variants are skipped.
 */
export async function checkDuplicates(wsId: string, unit: UnitWithId, t: Thresholds): Promise<CheckOutcome> {
  if (!unit.draftEmbedding) return outcome("pass", CHECK_COPY.duplicates.noEmbedding);
  const hits = await getStore().findNearest<Unit>(
    ws(wsId).units(),
    "draftEmbedding",
    unit.draftEmbedding,
    [
      ["kb", "==", unit.kb],
      ["language", "==", unit.language],
    ],
    CANDIDATES,
  );
  const best = hits.find(
    (h) => h.doc.id !== unit.id && h.doc.variantGroupId !== unit.variantGroupId && COMPARED.has(h.doc.status),
  );
  if (!best) return outcome("pass", CHECK_COPY.duplicates.pass);

  const cosine = Math.round((1 - best.distance) * 10_000) / 10_000;
  const a = unitText(unit);
  const b = unitText(best.doc);
  const pct = Math.round(cosine * 100);
  const identical = norm(a) === norm(b);

  if (cosine >= t.duplicateCosine || (cosine >= t.nearDuplicateCosine && identical)) {
    const ev: DuplicateEvidence = {
      otherUnitId: best.doc.id,
      cosine,
      kind: "duplicate",
      difference: "wording_only",
      diff: { a, b },
    };
    return outcome("fail", CHECK_COPY.duplicates.duplicate(best.doc.title, pct), JSON.stringify(ev));
  }
  if (cosine < t.nearDuplicateCosine) return outcome("pass", CHECK_COPY.duplicates.pass);

  const { data } = await getAi().generate({
    system: DUPLICATE_SYSTEM,
    user: duplicateUser(a, b),
    schema: DuplicateDifferenceSchema,
    temperature: 0,
    wsId,
  });
  const ev: DuplicateEvidence = {
    otherUnitId: best.doc.id,
    cosine,
    kind: "near_duplicate",
    difference: data.difference,
    diff: { a, b },
  };
  const detail =
    data.difference === "conflicting_facts"
      ? CHECK_COPY.duplicates.nearConflict(best.doc.title, pct)
      : CHECK_COPY.duplicates.nearWording(best.doc.title, pct);
  return outcome("warn", detail, JSON.stringify(ev));
}
