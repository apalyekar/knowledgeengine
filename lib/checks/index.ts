import { ingestDetail, INGEST_COPY } from "@/lib/copy/ingest";
import { ws } from "@/lib/db/paths";
import { getStore } from "@/lib/db/store";
import type { CheckRun, Unit } from "@/lib/domain/schemas";
import type { RunChecksArgs, RunChecksResult } from "@/lib/pipeline/ingest";
import { getThresholds } from "@/lib/settings/thresholds";
import { checkClassification } from "./classification";
import { checkCompleteness } from "./completeness";
import { checkDuplicates } from "./duplicates";
import { checkParity } from "./parity";
import { checkPhi } from "./phi";
import { checkReviewDate } from "./reviewDate";
import { checkSourceOfRecord } from "./sourceOfRecord";
import type { CheckName, CheckOutcome, UnitWithId } from "./types";

export type { CheckName, UnitWithId } from "./types";
export { CHECK_NAMES } from "./types";
export type { DuplicateEvidence } from "./duplicates";

/** Document id of a saved run. One per unit and version, so a re run overwrites. */
export const checkRunId = (unitId: string, version: number) => `${unitId}__v${version}`;

/** Runs all seven checks, saves the run under `checks/` and returns it. */
export async function runChecks(wsId: string, unit: UnitWithId): Promise<CheckRun> {
  const t = await getThresholds(wsId);
  const outcomes: Record<CheckName, CheckOutcome> = {
    phi: await checkPhi(wsId, unit),
    duplicates: await checkDuplicates(wsId, unit, t),
    classification: checkClassification(unit, t),
    completeness: checkCompleteness(unit),
    sourceOfRecord: await checkSourceOfRecord(wsId, unit),
    parity: await checkParity(wsId, unit),
    reviewDate: checkReviewDate(unit),
  };
  const run: CheckRun = {
    targetType: "unit",
    targetId: unit.id,
    version: unit.version,
    results: (Object.keys(outcomes) as CheckName[]).map((check) => ({ check, ...outcomes[check] })),
    ranAt: new Date().toISOString(),
  };
  await getStore().set(ws(wsId).check(checkRunId(unit.id, unit.version)), run);
  return run;
}

export const hasFailing = (run: CheckRun): boolean => run.results.some((r) => r.status === "fail");

/** Checks every unit an ingest saved. Counts failing and warning results across all of them. */
export async function runChecksForSource(a: RunChecksArgs): Promise<RunChecksResult> {
  if (a.unitIds.length === 0) return { fails: 0, warns: 0, detail: INGEST_COPY.noChecks };
  const store = getStore();
  let fails = 0;
  let warns = 0;
  for (const id of a.unitIds) {
    const unit = await store.get<Unit>(ws(a.wsId).unit(id));
    if (!unit) continue;
    const run = await runChecks(a.wsId, { ...unit, id });
    fails += run.results.filter((r) => r.status === "fail").length;
    warns += run.results.filter((r) => r.status === "warn").length;
  }
  return { fails, warns, detail: ingestDetail.checks(fails, warns) };
}
