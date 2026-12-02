import { CHECK_COPY } from "@/lib/copy/checks";
import { outcome, type CheckOutcome, type UnitWithId } from "./types";

export function checkCompleteness(unit: UnitWithId): CheckOutcome {
  const c = CHECK_COPY.completeness;
  const problems: string[] = [];
  const b = unit.body;
  if (b.type === "article") {
    if (b.sections.length === 0) problems.push(c.noSections);
  } else if (b.type === "task") {
    if (b.trigger.trim() === "") problems.push(c.noTrigger);
    if (b.steps.length === 0) problems.push(c.noSteps);
    const ids = new Set(b.steps.map((s) => s.id));
    for (const s of b.steps) {
      if (s.kind === "decision" && (s.branches?.length ?? 0) === 0) problems.push(c.noBranches(s.id));
      const targets = [...(s.next ? [s.next] : []), ...(s.branches ?? []).map((br) => br.next)];
      for (const next of targets) if (!ids.has(next)) problems.push(c.badNext(s.id, next));
    }
  } else {
    if (b.lines.length === 0) problems.push(c.noLines);
    for (const l of b.lines) if (l.text.trim() === "") problems.push(c.emptyLine(l.id));
  }
  return problems.length ? outcome("fail", problems.join(" "), problems.join("; ")) : outcome("pass", c.pass);
}
