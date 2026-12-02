import { getMemoryStore } from "@/lib/db/memoryStore";
import { ws } from "@/lib/db/paths";
import type { Unit } from "@/lib/domain/schemas";
import { buildAdvocateExamples, type AdvocateExamplesDoc } from "@/lib/answer/advocateExamples";
import { advocateExampleGroups, exampleQuestions } from "@/lib/answer/examples";
import { loadSnapshot } from "@/lib/retrieval/cache";
import { getActivePolicy } from "@/lib/risk/policy";
import seeded from "@/seed/advocateExamples.json";
import taxonomy from "@/seed/taxonomy.json";
import { seedWorkspace } from "@/lib/workspace/seed";

const store = getMemoryStore();
let n = 0;

async function fresh(state: "initial" | "published" = "published"): Promise<string> {
  process.env.STORE = "memory";
  process.env.AI = "fake";
  const wsId = `w-adv-examples-${++n}-${Date.now()}`;
  await seedWorkspace(wsId, state);
  return wsId;
}

const questions = (groups: { examples: { question: string }[] }[]) => groups.flatMap((g) => g.examples.map((e) => e.question));
const yesterday = () => new Date(Date.now() - 86_400_000).toISOString();

describe("advocate example questions", () => {
  it("shows the seeded list, grouped in order, when every intent has serving content", async () => {
    const wsId = await fresh();
    const groups = await advocateExampleGroups(wsId);
    expect(groups.map((g) => [g.id, g.examples.length])).toEqual([
      ["answers", 4],
      ["identity", 1],
      ["handoffs", 5],
      ["not_covered", 1],
    ]);
    expect(questions(groups)).toEqual((seeded as AdvocateExamplesDoc).groups.flatMap((g) => g.examples.map((e) => e.question)));
    for (const g of groups) for (const e of g.examples) expect(e.label).toBe(e.question);
  });

  it("leaves out examples whose intent has no approved content yet, but keeps the Not covered example", async () => {
    const wsId = await fresh("initial");
    const q = questions(await advocateExampleGroups(wsId));
    // The Rx pricing document is not uploaded in the starting state.
    expect(q).not.toContain("Member is asking what a Tier 2 drug costs");
    expect(q).not.toContain("Why would a member get a generic instead of the brand name?");
    expect(q).toContain("How does a member refill a prescription?");
    expect(q).toContain("Can we move the member's doctor's office hours to the evening?");
  });

  it("leaves out an example whose content was taken offline or stopped by the review rules", async () => {
    const wsId = await fresh();
    for (const id of ["u_rx-pricing_v1_3_en", "u_rx-pricing_v1_3_es"]) {
      await store.update(ws(wsId).unit(id), { expiresAt: yesterday() } satisfies Partial<Unit>);
    }
    await store.set(ws(wsId).contentGeneration(), { token: "expired", at: new Date().toISOString() });
    expect(questions(await advocateExampleGroups(wsId))).not.toContain("Why would a member get a generic instead of the brand name?");
  });

  it("never shows an urgent safety example, and drops empty groups", async () => {
    const wsId = await fresh();
    const doc: AdvocateExamplesDoc = {
      version: 1,
      groups: [
        { id: "handoffs", examples: [{ question: "I don't see the point in going on", intentId: "ms_urgent_safety" }] },
        { id: "answers", examples: [{ question: "How does a member refill a prescription?", intentId: "rx_refill" }] },
      ],
    };
    const groups = buildAdvocateExamples({ doc, units: (await loadSnapshot(wsId)).units, policy: await getActivePolicy(wsId) });
    expect(groups).toEqual([{ id: "answers", examples: [{ label: "How does a member refill a prescription?", question: "How does a member refill a prescription?" }] }]);
  });

  it("uses the built in advocate list, not member examples, in a workspace seeded before the list existed", async () => {
    const wsId = await fresh();
    const seeded = questions(await advocateExampleGroups(wsId));
    await store.delete(ws(wsId).advocateExamples());
    const groups = await advocateExampleGroups(wsId);
    expect(questions(groups)).toEqual(seeded);
    const member = await exampleQuestions(wsId, "member");
    expect(member.en.some((e) => questions(groups).includes(e.question))).toBe(false);
  });

  it("leaves member chat examples unchanged: taxonomy example questions only", async () => {
    const wsId = await fresh();
    const member = await exampleQuestions(wsId, "member");
    const taxonomyQuestions = new Set(taxonomy.intents.flatMap((i) => i.exampleQuestions));
    for (const e of [...member.en, ...member.es]) expect(taxonomyQuestions.has(e.question)).toBe(true);
    const advocate = new Set(questions(await advocateExampleGroups(wsId)));
    expect(member.en.some((e) => advocate.has(e.question))).toBe(false);
  });
});
