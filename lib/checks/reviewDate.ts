import { CHECK_COPY } from "@/lib/copy/checks";
import { outcome, type CheckOutcome, type UnitWithId } from "./types";

export function checkReviewDate(unit: UnitWithId, now: Date = new Date()): CheckOutcome {
  const c = CHECK_COPY.reviewDate;
  const review = Date.parse(unit.reviewBy);
  const evidence = `reviewBy ${unit.reviewBy || "unset"}, expiresAt ${unit.expiresAt ?? "unset"}`;
  if (!unit.reviewBy || Number.isNaN(review)) return outcome("fail", c.missing, evidence);
  if (review <= now.getTime()) return outcome("fail", c.past, evidence);
  if (unit.expiresAt) {
    const expiry = Date.parse(unit.expiresAt);
    if (Number.isNaN(expiry) || expiry <= review) return outcome("fail", c.expiry, evidence);
  }
  return outcome("pass", c.pass, evidence);
}
