import { z } from "zod";
import type { RiskPolicy } from "@/lib/domain/schemas";
import type { UnitWithId } from "@/lib/retrieval/cache";
import { ruleTier } from "@/lib/risk/rules";
import type { Suggestion } from "./suggestions";

/**
 * The advocate view's example questions (decision log 2026-12-01): an owner approved list in an advocate's voice,
 * kept as seeded workspace data (`settings/advocateExamples`), grouped under small headings. Each example names
 * the intent whose approved content answers it; `intentId: null` marks an example that is meant to show the
 * decline ("Not covered"), so it needs no content.
 */
export const ADVOCATE_EXAMPLE_GROUPS = ["answers", "identity", "handoffs", "not_covered"] as const;
export type AdvocateExampleGroupId = (typeof ADVOCATE_EXAMPLE_GROUPS)[number];

export const AdvocateExamplesDoc = z.object({
  version: z.number().int().positive(),
  groups: z.array(
    z.object({
      id: z.enum(ADVOCATE_EXAMPLE_GROUPS),
      examples: z.array(z.object({ question: z.string().trim().min(1).max(300), intentId: z.string().min(1).nullable() })).max(20),
    }),
  ),
});
export type AdvocateExamplesDoc = z.infer<typeof AdvocateExamplesDoc>;

export type AdvocateExampleGroup = { id: AdvocateExampleGroupId; examples: Suggestion[] };

/**
 * The groups to show: an example stays only while its intent has an approved, serving piece in English (the
 * advocate view is in English); the units passed in must already exclude pieces taken offline or stopped by the
 * review rules. An example the policy phrases treat as urgent safety (R4) is never shown. Empty groups are left
 * out. Deterministic: the seeded order is kept.
 */
export function buildAdvocateExamples(input: { doc: AdvocateExamplesDoc; units: UnitWithId[]; policy: RiskPolicy }): AdvocateExampleGroup[] {
  const serving = input.units.filter((u) => u.language === "en" && u.retrievable && !u.offline && u.status !== "retired" && u.published);
  const hasContent = (intentId: string) => serving.some((u) => u.intentIds.includes(intentId));
  const seen = new Set<string>();
  const out: AdvocateExampleGroup[] = [];
  for (const group of input.doc.groups) {
    const examples: Suggestion[] = [];
    for (const e of group.examples) {
      const q = e.question.trim();
      if (seen.has(q.toLowerCase())) continue;
      if (e.intentId !== null && !hasContent(e.intentId)) continue;
      if (ruleTier(q, input.policy, "en")?.tier === "R4") continue;
      seen.add(q.toLowerCase());
      examples.push({ label: q, question: q });
    }
    if (examples.length) out.push({ id: group.id, examples });
  }
  return out;
}
