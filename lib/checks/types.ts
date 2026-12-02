import type { CheckResult, Unit } from "@/lib/domain/schemas";

export type CheckName =
  | "phi"
  | "duplicates"
  | "classification"
  | "completeness"
  | "sourceOfRecord"
  | "parity"
  | "reviewDate";

export const CHECK_NAMES: CheckName[] = [
  "phi",
  "duplicates",
  "classification",
  "completeness",
  "sourceOfRecord",
  "parity",
  "reviewDate",
];

/** A unit together with its document id. */
export type UnitWithId = Unit & { id: string };

export type CheckOutcome = Omit<CheckResult, "check">;

export const outcome = (status: CheckOutcome["status"], detail: string, evidence = ""): CheckOutcome => ({
  status,
  detail,
  evidence,
});
