import { GOVERNANCE_COPY } from "@/lib/copy/governance";
import { ws } from "@/lib/db/paths";
import type { Edge } from "@/lib/domain/schemas";
import { mergeUnits, recommendCanonical } from "@/lib/governance/merge";
import { resolveConflict } from "@/lib/governance/workflow";
import { ACTORS, auditLog, flag, getUnit, httpError, script, setup, source, store, unit } from "./helpers";

const ref = (sourceId: string, sectionId: string) => ({ sourceId, sourceVersion: 1, sectionId, sectionHash: "h" });

describe("recommendCanonical", () => {
  it("prefers the unit backed by a source of record, then the more recent one", async () => {
    const wsId = await setup({
      a: unit({ sourceRefs: [ref("nosor", "s1")], updatedAt: "2026-06-01T00:00:00.000Z" }),
      b: unit({ sourceRefs: [ref("src1", "s1")], updatedAt: "2026-01-01T00:00:00.000Z" }),
      c: unit({ sourceRefs: [ref("src1", "s2")], updatedAt: "2026-03-01T00:00:00.000Z" }),
    });
    await store.set(ws(wsId).source("nosor"), source({ sourceOfRecord: { system: "Upload", reference: "" } }));
    expect(await recommendCanonical(wsId, "a", "b")).toBe("b");
    expect(await recommendCanonical(wsId, "b", "c")).toBe("c");
  });
});

describe("mergeUnits", () => {
  it("retires the duplicate, moves its sourceRefs and links it with a duplicate_of edge", async () => {
    const wsId = await setup({
      keep: unit({ sourceRefs: [ref("src1", "s1")], updatedAt: "2026-06-01T00:00:00.000Z" }),
      drop: unit({ sourceRefs: [ref("src1", "s1"), ref("src1", "s9")], updatedAt: "2026-01-01T00:00:00.000Z" }),
    });
    await flag(wsId, "drop", "keep");
    await mergeUnits(wsId, ACTORS.marcus, { canonicalId: "keep", retiredId: "drop" });

    const keep = await getUnit(wsId, "keep");
    expect(keep.sourceRefs).toEqual([ref("src1", "s1"), ref("src1", "s9")]);
    expect(keep.canonicalOf).toEqual(["drop"]);
    const drop = await getUnit(wsId, "drop");
    expect(drop).toMatchObject({ status: "retired", retrievable: false });
    const edges = await store.list<Edge>(ws(wsId).edges());
    expect(edges).toEqual([expect.objectContaining({ from: "drop", to: "keep", type: "duplicate_of", createdBy: "marcus" })]);
    const event = (await auditLog(wsId)).find((e) => e.action === "units_merged");
    expect(event).toMatchObject({ actorId: "marcus", targetId: "keep" });
  });

  it("keeps a published copy but stops serving a retired duplicate", async () => {
    const pub = {
      version: 1,
      title: "Old",
      summary: "s",
      body: { type: "article" as const, sections: [] },
      searchText: "Old",
      embedding: new Array<number>(768).fill(0.1),
      publishedAt: "2026-01-01T00:00:00.000Z",
      publishedBy: "marcus",
    };
    const wsId = await setup({
      keep: unit({ updatedAt: "2026-06-01T00:00:00.000Z" }),
      drop: unit({ status: "approved", published: pub, retrievable: true, servingState: "live" }),
    });
    await flag(wsId, "keep", "drop");
    await mergeUnits(wsId, ACTORS.priya, { canonicalId: "keep", retiredId: "drop" });
    const drop = await getUnit(wsId, "drop");
    expect(drop.retrievable).toBe(false);
    expect(drop.published).toEqual(pub);
  });

  it("returns 403 when a Reviewer merges scripts, and lets Legal do it", async () => {
    const wsId = await setup({
      s1: script(["Prices may change."], { updatedAt: "2026-06-01T00:00:00.000Z" }),
      s2: script(["Prices can change."]),
    });
    await flag(wsId, "s2", "s1");
    const e = await httpError(mergeUnits(wsId, ACTORS.marcus, { canonicalId: "s1", retiredId: "s2" }));
    expect(e.status).toBe(403);
    expect((await auditLog(wsId)).some((a) => a.action === "denied" && a.actorId === "marcus")).toBe(true);
    await mergeUnits(wsId, ACTORS.dana, { canonicalId: "s1", retiredId: "s2" });
    expect((await getUnit(wsId, "s2")).status).toBe("retired");
  });

  it("requires a rationale when the non recommended unit is kept", async () => {
    const wsId = await setup({
      s1: script(["Prices may change."], { updatedAt: "2026-06-01T00:00:00.000Z" }),
      s2: script(["Prices can change."]),
    });
    await flag(wsId, "s2", "s1");
    const e = await httpError(mergeUnits(wsId, ACTORS.dana, { canonicalId: "s2", retiredId: "s1" }));
    expect(e).toMatchObject({ status: 400, message: GOVERNANCE_COPY.mergeRationale });
    await mergeUnits(wsId, ACTORS.dana, { canonicalId: "s2", retiredId: "s1", rationale: "Shorter for callers." });
    const event = (await auditLog(wsId)).find((a) => a.action === "units_merged");
    expect(event?.after).toMatchObject({ recommendedId: "s1", rationale: "Shorter for callers." });
  });

  it("refuses merges across types, the same unit, or a retired unit", async () => {
    const wsId = await setup({ a: unit(), s: script(["x y z"]), r: unit({ status: "retired" }) });
    await flag(wsId, "a", "r");
    expect((await httpError(mergeUnits(wsId, ACTORS.dana, { canonicalId: "a", retiredId: "s" }))).status).toBe(400);
    expect((await httpError(mergeUnits(wsId, ACTORS.marcus, { canonicalId: "a", retiredId: "a" }))).status).toBe(400);
    expect((await httpError(mergeUnits(wsId, ACTORS.marcus, { canonicalId: "a", retiredId: "r" }))).status).toBe(409);
    expect((await httpError(mergeUnits(wsId, ACTORS.marcus, { canonicalId: "a", retiredId: "zz" }))).status).toBe(404);
  });

  it("refuses a pair the duplicate check never flagged, so a live unit cannot be retired at will", async () => {
    const wsId = await setup({ a: unit({ updatedAt: "2026-06-01T00:00:00.000Z" }), b: unit() });
    await flag(wsId, "a", "someone_else");
    const e = await httpError(mergeUnits(wsId, ACTORS.priya, { canonicalId: "a", retiredId: "b" }));
    expect(e).toMatchObject({ status: 409, message: GOVERNANCE_COPY.mergeNotFlagged });
    expect((await getUnit(wsId, "b")).status).toBe("draft");
  });

  it("refuses a flag from an older version of the unit", async () => {
    const wsId = await setup({ a: unit({ updatedAt: "2026-06-01T00:00:00.000Z" }), b: unit() });
    await flag(wsId, "b", "a");
    await store.update(ws(wsId).unit("b"), { version: 2 });
    const e = await httpError(mergeUnits(wsId, ACTORS.priya, { canonicalId: "a", retiredId: "b" }));
    expect(e).toMatchObject({ status: 409, message: GOVERNANCE_COPY.mergeNotFlagged });
  });

  it("refuses conflicting facts until resolved, then only keeps the authoritative unit", async () => {
    const wsId = await setup({ a: unit({ updatedAt: "2026-06-01T00:00:00.000Z" }), b: unit() });
    await flag(wsId, "a", "b", "conflicting_facts");
    const unresolved = await httpError(mergeUnits(wsId, ACTORS.dana, { canonicalId: "a", retiredId: "b" }));
    expect(unresolved).toMatchObject({ status: 409, message: GOVERNANCE_COPY.mergeConflict });

    await resolveConflict(wsId, ACTORS.dana, { unitId: "a", otherUnitId: "b", authoritativeUnitId: "b", rationale: "Plan of record." });
    const wrong = await httpError(mergeUnits(wsId, ACTORS.dana, { canonicalId: "a", retiredId: "b" }));
    expect(wrong).toMatchObject({ status: 409, message: GOVERNANCE_COPY.mergeKeepAuthoritative });

    // The authoritative unit is kept without a rationale, even though recency recommends the other.
    await mergeUnits(wsId, ACTORS.dana, { canonicalId: "b", retiredId: "a" });
    expect((await getUnit(wsId, "a")).status).toBe("retired");
  });

  it("refuses an Author merging a conflicting pair, so the gate cannot be bypassed", async () => {
    const wsId = await setup({ a: unit({ updatedAt: "2026-06-01T00:00:00.000Z" }), b: unit() });
    await flag(wsId, "a", "b", "conflicting_facts");
    const e = await httpError(mergeUnits(wsId, ACTORS.priya, { canonicalId: "a", retiredId: "b" }));
    expect(e).toMatchObject({ status: 409, message: GOVERNANCE_COPY.mergeConflict });
    expect((await getUnit(wsId, "b")).status).toBe("draft");
  });

  it("needs the matching approver or a resolver for legal and clinical class units", async () => {
    const wsId = await setup({
      l1: unit({ regulatedClass: "legal", updatedAt: "2026-06-01T00:00:00.000Z" }),
      l2: unit({ regulatedClass: "legal" }),
      c1: unit({ regulatedClass: "clinical", updatedAt: "2026-06-01T00:00:00.000Z" }),
      c2: unit({ regulatedClass: "clinical" }),
    });
    await flag(wsId, "l2", "l1");
    await flag(wsId, "c2", "c1");
    for (const actor of [ACTORS.priya, ACTORS.marcus]) {
      expect((await httpError(mergeUnits(wsId, actor, { canonicalId: "l1", retiredId: "l2" }))).status).toBe(403);
      expect((await httpError(mergeUnits(wsId, actor, { canonicalId: "c1", retiredId: "c2" }))).status).toBe(403);
    }
    const denied = (await auditLog(wsId)).filter((a) => a.action === "denied");
    expect(denied).toHaveLength(4);
    await mergeUnits(wsId, ACTORS.dana, { canonicalId: "l1", retiredId: "l2" });
    await mergeUnits(wsId, ACTORS.lena, { canonicalId: "c1", retiredId: "c2" });
    expect((await getUnit(wsId, "l2")).status).toBe("retired");
    expect((await getUnit(wsId, "c2")).status).toBe("retired");
  });
});
