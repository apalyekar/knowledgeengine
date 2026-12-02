import { CHECK_COPY } from "@/lib/copy/checks";
import type { Thresholds } from "@/lib/domain/schemas";
import { outcome, type CheckOutcome, type UnitWithId } from "./types";

export function checkClassification(unit: UnitWithId, t: Thresholds): CheckOutcome {
  const pct = Math.round(unit.aiConfidence * 100);
  const evidence = `confidence ${unit.aiConfidence}, intents ${unit.intentIds.length}`;
  if (unit.intentIds.length === 0) return outcome("fail", CHECK_COPY.classification.noIntent, evidence);
  if (unit.aiConfidence < t.classificationMinConfidence) {
    return outcome(
      "fail",
      CHECK_COPY.classification.lowConfidence(pct, Math.round(t.classificationMinConfidence * 100)),
      evidence,
    );
  }
  return outcome("pass", CHECK_COPY.classification.pass(pct), evidence);
}
