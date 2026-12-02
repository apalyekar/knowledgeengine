import { checkRunId } from "@/lib/checks";
import { ws } from "@/lib/db/paths";
import type { CheckRun } from "@/lib/domain/schemas";
import { getSourceDetail } from "@/lib/studio/data";
import { flag, getUnit, setup, store, unit } from "../governance/helpers";

const ref = [{ sourceId: "src1", sourceVersion: 1, sectionId: "s1", sectionHash: "x" }];

async function failing(wsId: string, unitId: string) {
  const u = await getUnit(wsId, unitId);
  const run: CheckRun = {
    targetType: "unit",
    targetId: unitId,
    version: u.version,
    results: [
      { check: "phi", status: "pass", detail: "ok", evidence: "" },
      { check: "completeness", status: "fail", detail: "Add a summary.", evidence: "" },
    ],
    ranAt: new Date().toISOString(),
  };
  await store.set(ws(wsId).check(checkRunId(unitId, u.version)), run);
}

describe("document page: what needs attention", () => {
  it("names a duplicate by title and similarity, lists a failing check, and lists a pair once", async () => {
    const wsId = await setup({
      a: unit({ title: "Refill reasons", sourceRefs: ref }),
      b: unit({ title: "Refill reasons copy", sourceRefs: ref }),
      c: unit({ title: "Copay basics", sourceRefs: ref }),
      other: unit({ title: "Published refill article", status: "approved", sourceRefs: [{ ...ref[0], sourceId: "elsewhere" }] }),
    });
    await flag(wsId, "a", "b");
    await flag(wsId, "b", "a");
    await failing(wsId, "c");
    const detail = (await getSourceDetail(wsId, "src1"))!;
    const dups = detail.attention.filter((i) => i.check === "duplicates");
    expect(dups).toHaveLength(1);
    expect(dups[0].duplicate).toMatchObject({ similarity: 90, conflicting: false, resolved: false });
    expect(["Refill reasons", "Refill reasons copy"]).toContain(dups[0].duplicate!.otherTitle);
    expect(detail.attention.find((i) => i.unitId === "c")).toMatchObject({ check: "completeness", status: "fail", detail: "Add a summary." });
    // The units list keeps each unit's own issues, both sides of the pair included.
    expect(detail.units.find((u) => u.id === "a")!.issues.map((i) => i.check)).toEqual(["duplicates"]);
    expect(detail.units.find((u) => u.id === "b")!.issues.map((i) => i.check)).toEqual(["duplicates"]);
  });

  it("leaves out a duplicate of a unit that was retired or merged, and units serving their current version", async () => {
    const wsId = await setup({
      a: unit({ title: "Refill reasons", sourceRefs: ref }),
      gone: unit({ title: "Merged copy", status: "retired", sourceRefs: [{ ...ref[0], sourceId: "elsewhere" }] }),
      live: unit({ title: "Live article", status: "approved", sourceRefs: ref }),
    });
    await store.update(ws(wsId).unit("live"), { published: { ...(await getUnit(wsId, "live")), version: 1 } as never });
    await flag(wsId, "a", "gone");
    await failing(wsId, "live");
    const detail = (await getSourceDetail(wsId, "src1"))!;
    expect(detail.attention).toEqual([]);
    expect(detail.units.find((u) => u.id === "a")!.issues).toEqual([]);
  });
});
