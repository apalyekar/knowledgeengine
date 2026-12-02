import { CHECK_COPY } from "@/lib/copy/checks";
import { getStore } from "@/lib/db/store";
import { ws } from "@/lib/db/paths";
import type { Unit } from "@/lib/domain/schemas";
import { outcome, type CheckOutcome, type UnitWithId } from "./types";

const lineCount = (u: Unit) => (u.body.type === "script" ? u.body.lines.length : null);

/**
 * English: a missing or stale Spanish variant warns, because English may publish first. A script whose
 * line count differs from its Spanish variant fails. Spanish: needs its English original and, for
 * scripts, the same line count.
 */
export async function checkParity(wsId: string, unit: UnitWithId): Promise<CheckOutcome> {
  const c = CHECK_COPY.parity;
  const store = getStore();
  if (unit.language === "es") {
    const en = unit.translationOf ? await store.get<Unit>(ws(wsId).unit(unit.translationOf)) : null;
    if (!en) return outcome("fail", c.noOriginal);
    const a = lineCount(en);
    const b = lineCount(unit);
    if (a !== null && b !== null && a !== b) return outcome("fail", c.lines(a, b), `en ${a}, es ${b}`);
    return outcome("pass", c.passEs);
  }
  const group = await store.list<Unit>(ws(wsId).units(), [["variantGroupId", "==", unit.variantGroupId]]);
  const es = group.find((u) => u.id !== unit.id && u.language === "es");
  if (!es) return outcome("warn", c.noEs);
  const a = lineCount(unit);
  const b = lineCount(es);
  if (a !== null && b !== null && a !== b) return outcome("fail", c.lines(a, b), `en ${a}, es ${b}`);
  if (es.version !== unit.version) {
    return outcome("warn", c.staleEs(es.version, unit.version), `en v${unit.version}, es v${es.version}`);
  }
  return outcome("pass", c.passEn);
}
