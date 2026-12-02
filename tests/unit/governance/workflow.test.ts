import { checkRunId } from "@/lib/checks";
import { GOVERNANCE_COPY } from "@/lib/copy/governance";
import { ws } from "@/lib/db/paths";
import type { CheckRun, Review, Unit, UnitVersion } from "@/lib/domain/schemas";
import { decide, reviewId } from "@/lib/governance/reviews";
import { editUnit, publishUnit, resolveConflict, submitUnit } from "@/lib/governance/workflow";
import { fakeGuard } from "@/lib/guardrails/fakeGuard";
import { hashVerbatim } from "@/lib/guardrails/verbatim";
import { ACTORS, auditLog, flag, getUnit, httpError, script, setup, store, unit } from "./helpers";

const LINES = ["Prices may change.", "Call us for details."];

async function approvedScript() {
  const wsId = await setup({ s1: script(LINES) });
  await submitUnit(wsId, "s1", ACTORS.priya);
  await decide(wsId, "s1", ACTORS.marcus, { decision: "approved" });
  await decide(wsId, "s1", ACTORS.dana, { decision: "approved", attestation: true });
  return wsId;
}

describe("submitUnit", () => {
  it("moves a draft to in review with one pending review per required stage", async () => {
    const wsId = await setup({ s1: script(LINES) });
    const u = await submitUnit(wsId, "s1", ACTORS.priya);
    expect(u.status).toBe("in_review");
    const reviews = await store.list<Review>(ws(wsId).reviews(), [["unitId", "==", "s1"]]);
    expect(reviews.map((r) => r.stage).sort()).toEqual(["legal", "peer"]);
    expect(reviews.every((r) => r.decision === null && r.requestedBy === "priya" && r.version === 1)).toBe(true);
    expect((await auditLog(wsId)).map((e) => e.action)).toContain("unit_submitted");
  });

  it("refuses with 409 when a check fails", async () => {
    const bad = unit({ body: { type: "article", sections: [] } });
    const wsId = await setup({ a1: bad });
    const e = await httpError(submitUnit(wsId, "a1", ACTORS.priya));
    expect(e).toMatchObject({ status: 409, message: "Fix the failing checks before submitting." });
    expect((await getUnit(wsId, "a1")).status).toBe("draft");
  });

  it("is author only, and a denial is audited", async () => {
    const wsId = await setup({ a1: unit() });
    expect((await httpError(submitUnit(wsId, "a1", ACTORS.marcus))).status).toBe(403);
    expect((await auditLog(wsId)).some((e) => e.action === "denied")).toBe(true);
  });

  it("returns 404 for a missing unit", async () => {
    const wsId = await setup();
    expect((await httpError(submitUnit(wsId, "nope", ACTORS.priya))).status).toBe(404);
  });
});

describe("publishUnit", () => {
  it("refuses with 409 before every required stage is approved", async () => {
    const wsId = await setup({ s1: script(LINES) });
    await submitUnit(wsId, "s1", ACTORS.priya);
    await decide(wsId, "s1", ACTORS.marcus, { decision: "approved" });
    const e = await httpError(publishUnit(wsId, "s1", ACTORS.dana));
    expect(e).toMatchObject({ status: 409, message: GOVERNANCE_COPY.notApproved });
    expect((await getUnit(wsId, "s1")).published).toBeNull();
  });

  it("copies the working copy into published, then an edit leaves published alone", async () => {
    const wsId = await approvedScript();
    const u = await publishUnit(wsId, "s1", ACTORS.dana);
    expect(u.status).toBe("approved");
    expect(u.retrievable).toBe(true);
    expect(u.servingState).toBe("live");
    expect(u.published).toMatchObject({
      version: 1,
      title: "Pricing disclaimer",
      approvedTextHash: hashVerbatim(LINES),
      publishedBy: "dana",
    });
    expect(u.published?.searchText).toContain("Prices may change.");
    expect(u.published?.searchText).toContain("Pricing disclaimer");
    expect(u.published?.embedding).toHaveLength(768);
    const snap = await store.get<UnitVersion>(ws(wsId).unitVersion("s1", 1));
    expect(snap).toMatchObject({ version: 1, status: "approved", title: "Pricing disclaimer" });
    expect((await auditLog(wsId)).map((e) => e.action)).toContain("unit_published");

    const before = u.published;
    const newLines = ["Prices may change at any time.", "Call us for details."];
    const edited = await editUnit(wsId, "s1", ACTORS.priya, {
      body: {
        type: "script",
        usage: "disclaimer",
        lines: newLines.map((text, i) => ({ id: `l${i}`, text, verbatim: true, label: "Verbatim (Legal)" })),
        approvedTextHash: "forged",
      },
      changeSummary: "Clarify timing.",
    });
    expect(edited.status).toBe("draft");
    expect(edited.version).toBe(2);
    expect(edited.published).toEqual(before);
    expect(edited.retrievable).toBe(true);
    expect(edited.body.type === "script" && edited.body.approvedTextHash).toBe("");
    const stored = await getUnit(wsId, "s1");
    expect(stored.published).toEqual(before);
  });

  it("refuses to publish the same version twice", async () => {
    const wsId = await approvedScript();
    await publishUnit(wsId, "s1", ACTORS.dana);
    const e = await httpError(publishUnit(wsId, "s1", ACTORS.dana));
    expect(e).toMatchObject({ status: 409, message: GOVERNANCE_COPY.alreadyPublished });
  });

  it("is refused for roles without publish rights", async () => {
    const wsId = await approvedScript();
    expect((await httpError(publishUnit(wsId, "s1", ACTORS.priya))).status).toBe(403);
  });

  it("is published by the final approver only: a Reviewer cannot publish a Legal approved script", async () => {
    const wsId = await approvedScript();
    const e = await httpError(publishUnit(wsId, "s1", ACTORS.marcus));
    expect(e.status).toBe(403);
    const denied = (await auditLog(wsId)).filter((a) => a.action === "denied");
    expect(denied).toEqual([expect.objectContaining({ actorId: "marcus", targetId: "s1", after: { attempted: "approveLegal" } })]);
    expect((await getUnit(wsId, "s1")).published).toBeNull();
    expect((await publishUnit(wsId, "s1", ACTORS.dana)).servingState).toBe("live");
  });

  it("lets Clinical, not the Reviewer, publish a clinical unit", async () => {
    const wsId = await setup({ c1: unit({ regulatedClass: "clinical" }) });
    await submitUnit(wsId, "c1", ACTORS.priya);
    await decide(wsId, "c1", ACTORS.marcus, { decision: "approved" });
    await decide(wsId, "c1", ACTORS.lena, { decision: "approved" });
    expect((await httpError(publishUnit(wsId, "c1", ACTORS.marcus))).status).toBe(403);
    expect((await publishUnit(wsId, "c1", ACTORS.lena)).servingState).toBe("live");
  });

  it("publishes a Spanish unit on its own path", async () => {
    const wsId = await setup({ en: unit({ variantGroupId: "g-es" }), es: unit({ language: "es", variantGroupId: "g-es", translationOf: "en" }) });
    await submitUnit(wsId, "es", ACTORS.priya);
    await decide(wsId, "es", ACTORS.marcus, { decision: "approved" });
    const es = await publishUnit(wsId, "es", ACTORS.marcus);
    expect(es.servingState).toBe("live");
    expect((await getUnit(wsId, "en")).published).toBeNull();
  });
});

describe("conflict gate", () => {
  async function conflicted() {
    const wsId = await setup({ a1: unit(), a2: unit({ title: "Copays, older" }) });
    await submitUnit(wsId, "a1", ACTORS.priya);
    await decide(wsId, "a1", ACTORS.marcus, { decision: "approved" });
    const run = (await store.get<CheckRun>(ws(wsId).check(checkRunId("a1", 1))))!;
    run.results = run.results.map((r) =>
      r.check === "duplicates"
        ? {
            ...r,
            status: "warn",
            evidence: JSON.stringify({
              otherUnitId: "a2",
              cosine: 0.9,
              kind: "near_duplicate",
              difference: "conflicting_facts",
              diff: { a: "Tier 2 costs $15.", b: "Tier 2 costs $25." },
            }),
          }
        : r,
    );
    await store.set(ws(wsId).check(checkRunId("a1", 1)), run);
    return wsId;
  }

  it("blocks publishing until Legal or Clinical resolves the conflict", async () => {
    const wsId = await conflicted();
    const e = await httpError(publishUnit(wsId, "a1", ACTORS.marcus));
    expect(e).toMatchObject({ status: 409, message: "Resolve the conflicting source before publishing." });

    const input = { unitId: "a1", otherUnitId: "a2", authoritativeUnitId: "a1", rationale: "Newer plan document." };
    expect((await httpError(resolveConflict(wsId, ACTORS.marcus, input))).status).toBe(403);
    expect((await httpError(resolveConflict(wsId, ACTORS.dana, { ...input, rationale: " " }))).status).toBe(400);
    expect((await httpError(resolveConflict(wsId, ACTORS.dana, { ...input, authoritativeUnitId: "x" }))).status).toBe(400);
    await resolveConflict(wsId, ACTORS.dana, input);
    expect((await auditLog(wsId)).map((a) => a.action)).toContain("conflict_resolved");

    const u = await publishUnit(wsId, "a1", ACTORS.marcus);
    expect(u.servingState).toBe("live");
  });

  it("keeps blocking the unit whose source was not chosen", async () => {
    const wsId = await conflicted();
    await resolveConflict(wsId, ACTORS.lena, { unitId: "a1", otherUnitId: "a2", authoritativeUnitId: "a2", rationale: "Plan of record." });
    const e = await httpError(publishUnit(wsId, "a1", ACTORS.marcus));
    expect(e).toMatchObject({ status: 409, message: GOVERNANCE_COPY.conflictOtherChosen });
  });

  it("re-blocks publishing when the unit is edited after the resolution and the conflict persists", async () => {
    const wsId = await conflicted();
    await resolveConflict(wsId, ACTORS.dana, { unitId: "a1", otherUnitId: "a2", authoritativeUnitId: "a1", rationale: "Newer plan document." });
    await editUnit(wsId, "a1", ACTORS.priya, { summary: "How copays work in 2027." });
    await submitUnit(wsId, "a1", ACTORS.priya);
    await decide(wsId, "a1", ACTORS.marcus, { decision: "approved" });
    await flag(wsId, "a1", "a2", "conflicting_facts");
    const e = await httpError(publishUnit(wsId, "a1", ACTORS.marcus));
    expect(e).toMatchObject({ status: 409, message: GOVERNANCE_COPY.conflict });

    await resolveConflict(wsId, ACTORS.dana, { unitId: "a1", otherUnitId: "a2", authoritativeUnitId: "a1", rationale: "Still newer." });
    expect((await publishUnit(wsId, "a1", ACTORS.marcus)).servingState).toBe("live");
  });

  it("refuses to resolve a conflict that was never flagged", async () => {
    const wsId = await setup({ a1: unit(), a2: unit() });
    const e = await httpError(
      resolveConflict(wsId, ACTORS.dana, { unitId: "a1", otherUnitId: "a2", authoritativeUnitId: "a1", rationale: "x" }),
    );
    expect(e).toMatchObject({ status: 409, message: GOVERNANCE_COPY.noConflict });
  });
});

describe("editUnit", () => {
  it("returns a unit in review to draft and clears its approvals (acceptance 14)", async () => {
    const wsId = await setup({ s1: script(LINES) });
    await submitUnit(wsId, "s1", ACTORS.priya);
    await decide(wsId, "s1", ACTORS.marcus, { decision: "approved" });
    const u = await editUnit(wsId, "s1", ACTORS.priya, { title: "Pricing disclaimer v2" });
    expect(u).toMatchObject({ status: "draft", version: 2, title: "Pricing disclaimer v2" });
    expect(await store.get<Review>(ws(wsId).review(reviewId("s1", 1, "legal")))).toBeNull();
    expect(await store.get<Review>(ws(wsId).review(reviewId("s1", 1, "peer")))).toMatchObject({ decision: "approved" });

    // The old peer approval does not count for version 2.
    await submitUnit(wsId, "s1", ACTORS.priya);
    const pending = await store.list<Review>(ws(wsId).reviews(), [["version", "==", 2]]);
    expect(pending.every((r) => r.decision === null)).toBe(true);
    expect((await httpError(decide(wsId, "s1", ACTORS.dana, { decision: "approved", attestation: true }))).status).toBe(403);
    const run = await store.get<CheckRun>(ws(wsId).check(checkRunId("s1", 2)));
    expect(run?.version).toBe(2);
    const snap = await store.get<UnitVersion>(ws(wsId).unitVersion("s1", 2));
    expect(snap).toMatchObject({ version: 2, createdBy: "priya", title: "Pricing disclaimer v2" });
    expect((await auditLog(wsId)).map((e) => e.action)).toContain("unit_edited");
  });

  it("audits a committed edit even when the checks afterwards fail", async () => {
    const wsId = await setup({ a1: unit() });
    const spy = vi.spyOn(fakeGuard, "deidentify").mockRejectedValue(new Error("down"));
    try {
      await expect(editUnit(wsId, "a1", ACTORS.priya, { title: "Copays explained" })).rejects.toThrow();
    } finally {
      spy.mockRestore();
    }
    expect((await getUnit(wsId, "a1")).version).toBe(2);
    const edited = (await auditLog(wsId)).filter((e) => e.action === "unit_edited");
    expect(edited).toHaveLength(1);
    expect(edited[0].after).toMatchObject({ version: 2, status: "draft" });
  });

  it("validates the patch and the role", async () => {
    const wsId = await setup({ a1: unit() });
    expect((await httpError(editUnit(wsId, "a1", ACTORS.marcus, { title: "x" }))).status).toBe(403);
    expect((await httpError(editUnit(wsId, "a1", ACTORS.priya, {}))).status).toBe(400);
    const wrongBody = { body: { type: "task" as const, trigger: "t", inputs: [], steps: [] } };
    expect((await httpError(editUnit(wsId, "a1", ACTORS.priya, wrongBody))).status).toBe(400);
    const u: Unit = await getUnit(wsId, "a1");
    expect(u.version).toBe(1);
  });

  it("refuses to edit a retired unit", async () => {
    const wsId = await setup({ a1: unit({ status: "retired" }) });
    expect((await httpError(editUnit(wsId, "a1", ACTORS.priya, { title: "x" }))).status).toBe(409);
  });
});
