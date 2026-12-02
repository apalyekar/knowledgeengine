import { fakeAi } from "@/lib/ai/fakeAi";
import { decide } from "@/lib/governance/reviews";
import { mergeUnits } from "@/lib/governance/merge";
import { publishUnit, submitUnit } from "@/lib/governance/workflow";
import { retrieve } from "@/lib/retrieval/retrieve";
import { ACTORS, flag, script, setup, unit } from "../governance/helpers";

const q = (text: string) => ({ text, kb: "pharmacy" as const, language: "en" as const });
const ids = async (wsId: string, text: string) => (await retrieve(wsId, q(text))).candidates.map((c) => c.unit.id);

describe("cache invalidation end to end", () => {
  it("publishUnit makes the new unit retrievable at once", async () => {
    const wsId = await setup({ s1: script(["Prices may change.", "Call us for details."]) });
    expect(await ids(wsId, "prices may change")).not.toContain("s1");
    await submitUnit(wsId, "s1", ACTORS.priya);
    await decide(wsId, "s1", ACTORS.marcus, { decision: "approved" });
    await decide(wsId, "s1", ACTORS.dana, { decision: "approved", attestation: true });
    await publishUnit(wsId, "s1", ACTORS.dana);
    expect(await ids(wsId, "prices may change")).toContain("s1");
  });

  it("mergeUnits removes the retired unit at once", async () => {
    const [vec] = await fakeAi.embed(["Okapi handling"], "x");
    const pub = (title: string) => ({
      title,
      retrievable: true,
      servingState: "live" as const,
      status: "approved" as const,
      published: {
        version: 1,
        title,
        summary: "s",
        body: unit().body,
        searchText: `${title} okapi handling`,
        embedding: vec,
        publishedAt: "2026-01-01T00:00:00.000Z",
        publishedBy: "marcus",
      },
    });
    const wsId = await setup({ keep: unit(pub("Okapi keep")), drop: unit(pub("Okapi drop")) });
    expect(await ids(wsId, "okapi handling")).toEqual(expect.arrayContaining(["keep", "drop"]));
    await flag(wsId, "drop", "keep");
    await mergeUnits(wsId, ACTORS.marcus, { canonicalId: "keep", retiredId: "drop", rationale: "Newer wording." });
    const after = await ids(wsId, "okapi handling");
    expect(after).toContain("keep");
    expect(after).not.toContain("drop");
  });
});
