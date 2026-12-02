import type { Unit } from "@/lib/domain/schemas";

/** All body text of a unit, one line per field. */
export function unitText(unit: Pick<Unit, "title" | "summary" | "body">): string {
  const b = unit.body;
  const parts: string[] = [unit.title, unit.summary];
  if (b.type === "article") {
    for (const s of b.sections) parts.push(s.heading, s.text);
  } else if (b.type === "task") {
    parts.push(b.trigger);
    for (const i of b.inputs) parts.push(i.name, i.description);
    for (const s of b.steps) {
      parts.push(s.text);
      if (s.system) parts.push(s.system);
      for (const br of s.branches ?? []) parts.push(br.condition);
    }
  } else {
    for (const l of b.lines) parts.push(l.text);
  }
  return parts.filter((p) => p.trim() !== "").join("\n");
}
