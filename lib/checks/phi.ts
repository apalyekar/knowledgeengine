import { CHECK_COPY } from "@/lib/copy/checks";
import { getGuard } from "@/lib/guardrails/guard";
import { outcome, type CheckOutcome, type UnitWithId } from "./types";
import { unitText } from "./text";

/** Runs de identification on the text of the unit. Evidence holds counts by type, never the values. */
export async function checkPhi(wsId: string, unit: UnitWithId): Promise<CheckOutcome> {
  const { findings } = await getGuard().deidentify(unitText(unit), wsId);
  if (findings.length === 0) return outcome("pass", CHECK_COPY.phi.pass);
  const total = findings.reduce((n, f) => n + f.count, 0);
  return outcome("fail", CHECK_COPY.phi.fail(total), findings.map((f) => `${f.infoType}: ${f.count}`).join(", "));
}
