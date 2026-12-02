import { ws } from "@/lib/db/paths";
import type { Review, Unit } from "@/lib/domain/schemas";
import { GOVERNANCE_COPY } from "@/lib/copy/governance";
import { decide, requiredStages, reviewId } from "@/lib/governance/reviews";
import { submitUnit } from "@/lib/governance/workflow";
import { hashVerbatim } from "@/lib/guardrails/verbatim";
import { ACTORS, auditLog, getUnit, httpError, script, setup, store, unit } from "./helpers";

const approve = { decision: "approved" as const };
const attest = { decision: "approved" as const, attestation: true };

describe("requiredStages", () => {
  it("maps class and type to the approval path", () => {
    expect(requiredStages(unit({ regulatedClass: "none" }))).toEqual(["peer"]);
    expect(requiredStages(unit({ regulatedClass: "clinical" }))).toEqual(["peer", "clinical"]);
    expect(requiredStages(unit({ regulatedClass: "legal" }))).toEqual(["peer", "legal"]);
    expect(requiredStages(script(["Read this."], { regulatedClass: "none" }))).toEqual(["peer", "legal"]);
    expect(requiredStages(script(["Call 911 now."], { regulatedClass: "clinical" }))).toEqual(["peer", "clinical", "legal"]);
  });
});

describe("decide", () => {
  it("takes a script through peer then legal, and records the approved hash on legal approval", async () => {
    const wsId = await setup({ s1: script(["Prices may change.", "Call us for details."]) });
    await submitUnit(wsId, "s1", ACTORS.priya);
    let u = await decide(wsId, "s1", ACTORS.marcus, approve);
    expect(u.status).toBe("in_review");
    u = await decide(wsId, "s1", ACTORS.dana, attest);
    expect(u.status).toBe("approved");
    expect(u.body.type === "script" && u.body.approvedTextHash).toBe(
      hashVerbatim(["Prices may change.", "Call us for details."]),
    );
    const legal = await store.get<Review>(ws(wsId).review(reviewId("s1", 1, "legal")));
    expect(legal).toMatchObject({ decidedBy: "dana", decision: "approved", attestation: true, version: 1 });
    const actions = (await auditLog(wsId)).map((e) => e.action);
    expect(actions.filter((a) => a === "review_approved")).toHaveLength(2);
  });

  it("refuses legal approval before peer review by asking for the peer stage role", async () => {
    const wsId = await setup({ s1: script(["Prices may change."]) });
    await submitUnit(wsId, "s1", ACTORS.priya);
    const e = await httpError(decide(wsId, "s1", ACTORS.dana, attest));
    expect(e.status).toBe(403);
  });

  it("returns 403 when a Reviewer tries the legal stage, and audits the denial", async () => {
    const wsId = await setup({ s1: script(["Prices may change."]) });
    await submitUnit(wsId, "s1", ACTORS.priya);
    await decide(wsId, "s1", ACTORS.marcus, approve);
    const e = await httpError(decide(wsId, "s1", ACTORS.marcus, approve));
    expect(e.status).toBe(403);
    const denied = (await auditLog(wsId)).filter((a) => a.action === "denied");
    expect(denied).toHaveLength(1);
    expect(denied[0]).toMatchObject({ actorId: "marcus", targetId: "s1" });
  });

  it("returns 403 when the author approves their own unit, and writes a denied audit event", async () => {
    const wsId = await setup({ a1: unit() });
    await submitUnit(wsId, "a1", ACTORS.priya);
    const e = await httpError(decide(wsId, "a1", ACTORS.priya, approve));
    expect(e.status).toBe(403);
    const denied = (await auditLog(wsId)).filter((a) => a.action === "denied");
    expect(denied).toHaveLength(1);
    expect(denied[0]).toMatchObject({ actorId: "priya", actorRole: "author", targetType: "unit", targetId: "a1" });
    expect((await getUnit(wsId, "a1")).status).toBe("in_review");
  });

  it("enforces two person review even when the role would allow it", async () => {
    const wsId = await setup({ a1: unit({ status: "in_review" }) });
    const pending: Review = {
      unitId: "a1",
      version: 1,
      stage: "peer",
      requestedBy: "marcus",
      decidedBy: null,
      decision: null,
      comment: "",
      attestation: false,
      decidedAt: null,
    };
    await store.set(ws(wsId).review(reviewId("a1", 1, "peer")), pending);
    const e = await httpError(decide(wsId, "a1", ACTORS.marcus, approve));
    expect(e).toMatchObject({ status: 403, message: GOVERNANCE_COPY.ownWork });
    expect((await auditLog(wsId)).some((a) => a.action === "denied" && a.actorId === "marcus")).toBe(true);
  });

  it("requires the attestation for legal approval", async () => {
    const wsId = await setup({ s1: script(["Prices may change."]) });
    await submitUnit(wsId, "s1", ACTORS.priya);
    await decide(wsId, "s1", ACTORS.marcus, approve);
    const e = await httpError(decide(wsId, "s1", ACTORS.dana, approve));
    expect(e).toMatchObject({ status: 400, message: GOVERNANCE_COPY.attestationRequired });
  });

  it("requires a comment to request changes or reject", async () => {
    const wsId = await setup({ a1: unit(), a2: unit() });
    await submitUnit(wsId, "a1", ACTORS.priya);
    await submitUnit(wsId, "a2", ACTORS.priya);
    for (const decision of ["changes_requested", "rejected"] as const) {
      const e = await httpError(decide(wsId, "a1", ACTORS.marcus, { decision, comment: "  " }));
      expect(e).toMatchObject({ status: 400, message: GOVERNANCE_COPY.commentRequired });
    }
    let u = await decide(wsId, "a1", ACTORS.marcus, { decision: "changes_requested", comment: "Add the tier 2 price." });
    expect(u.status).toBe("changes_requested");
    u = await decide(wsId, "a2", ACTORS.marcus, { decision: "rejected", comment: "Not needed." });
    expect(u.status).toBe("draft");
    const actions = (await auditLog(wsId)).map((e) => e.action);
    expect(actions).toEqual(expect.arrayContaining(["review_changes_requested", "review_rejected"]));
  });

  it("needs clinical approval after peer review for a clinical unit", async () => {
    const wsId = await setup({ c1: unit({ regulatedClass: "clinical" }) });
    await submitUnit(wsId, "c1", ACTORS.priya);
    expect((await decide(wsId, "c1", ACTORS.marcus, approve)).status).toBe("in_review");
    expect((await httpError(decide(wsId, "c1", ACTORS.dana, attest))).status).toBe(403);
    expect((await decide(wsId, "c1", ACTORS.lena, approve)).status).toBe("approved");
  });

  it("refuses a decision on a unit that is not in review", async () => {
    const wsId = await setup({ a1: unit() });
    const e = await httpError(decide(wsId, "a1", ACTORS.marcus, approve));
    expect(e).toMatchObject({ status: 409, message: GOVERNANCE_COPY.notInReview });
  });

  it("refuses an actor that is not a known persona, such as a service identity", async () => {
    const wsId = await setup({ a1: unit() });
    await submitUnit(wsId, "a1", ACTORS.priya);
    const e = await httpError(decide(wsId, "a1", { personaId: "pipeline", role: "reviewer" }, approve));
    expect(e.status).toBe(403);
    const forged = await httpError(decide(wsId, "a1", { personaId: "priya", role: "reviewer" }, approve));
    expect(forged.status).toBe(403);
  });

  it("Review Focus 1: two parallel decisions on one version store exactly one approval", async () => {
    const wsId = await setup({ a1: unit() });
    await submitUnit(wsId, "a1", ACTORS.priya);
    const results = await Promise.allSettled([
      decide(wsId, "a1", ACTORS.marcus, approve),
      decide(wsId, "a1", ACTORS.marcus, { decision: "changes_requested", comment: "Shorten it." }),
    ]);
    const ok = results.filter((r) => r.status === "fulfilled");
    const failed = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(ok).toHaveLength(1);
    expect(failed).toHaveLength(1);
    expect(failed[0].reason).toMatchObject({ status: 409, message: "This was already decided by Marcus Reed." });

    const reviews = await store.list<Review>(ws(wsId).reviews(), [["unitId", "==", "a1"]]);
    expect(reviews).toHaveLength(1);
    expect(reviews[0].decidedBy).toBe("marcus");
    const u = await getUnit(wsId, "a1");
    const decided = reviews[0].decision;
    expect(u.status).toBe(decided === "approved" ? "approved" : "changes_requested");
    const decisions = (await auditLog(wsId)).filter((e) => e.action.startsWith("review_"));
    expect(decisions).toHaveLength(1);
  });

  it("uses the deciding persona's name in the already decided message", async () => {
    const wsId = await setup({ s1: script(["Prices may change."]) });
    await submitUnit(wsId, "s1", ACTORS.priya);
    await decide(wsId, "s1", ACTORS.marcus, approve);
    await decide(wsId, "s1", ACTORS.dana, attest);
    const e = await httpError(decide(wsId, "s1", ACTORS.dana, attest));
    expect(e).toMatchObject({ status: 409, message: "This was already decided by Dana Ortiz." });
    const u: Unit = await getUnit(wsId, "s1");
    expect(u.status).toBe("approved");
  });
});
