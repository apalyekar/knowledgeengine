import { CHECK_COPY } from "@/lib/copy/checks";
import { getStore } from "@/lib/db/store";
import { ws } from "@/lib/db/paths";
import type { Source } from "@/lib/domain/schemas";
import { outcome, type CheckOutcome, type UnitWithId } from "./types";

export async function checkSourceOfRecord(wsId: string, unit: UnitWithId): Promise<CheckOutcome> {
  const c = CHECK_COPY.sourceOfRecord;
  if (unit.sourceRefs.length === 0) return outcome("fail", c.none);
  const ids = [...new Set(unit.sourceRefs.map((r) => r.sourceId))];
  const store = getStore();
  const sources = await Promise.all(ids.map((id) => store.get<Source>(ws(wsId).source(id))));
  const ok = ids.filter((_, i) => (sources[i]?.sourceOfRecord.reference ?? "").trim() !== "");
  if (ok.length === 0) return outcome("fail", c.missing, ids.join(", "));
  return outcome("pass", c.pass, ok.join(", "));
}
