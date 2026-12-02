import { checkRunId } from "@/lib/checks";
import { GOVERNANCE_COPY } from "@/lib/copy/governance";
import { ws } from "@/lib/db/paths";
import type { AuditEvent, CheckRun, Intent, Review } from "@/lib/domain/schemas";
import { reviewId } from "@/lib/governance/reviews";
import { editUnit, submitUnit } from "@/lib/governance/workflow";
import { ACTORS, auditLog, getUnit, httpError, setup, store, unit } from "./helpers";

const intent = (label: string): Intent => ({ domain: "Pharmacy", topic: "Pricing", subtopic: label, label, exampleQuestions: [] });

async function withIntents(units: Parameters<typeof setup>[0]) {
  const wsId = await setup(units);
  await store.set(ws(wsId).intent("rx_pricing"), intent("Prescription pricing"));
  await store.set(ws(wsId).intent("rx_tiers"), intent("Drug tiers"));
  return wsId;
}

describe("editing intent tags (spec 7.7)", () => {
  it("records the Author's intents on a new draft version, reruns checks and audits the change", async () => {
    const wsId = await withIntents({ a1: unit() });
    const updated = await editUnit(wsId, "a1", ACTORS.priya, { intentIds: ["rx_tiers", "rx_pricing", "rx_tiers"] });
    expect(updated).toMatchObject({ version: 2, status: "draft", intentIds: ["rx_tiers", "rx_pricing"] });
    expect((await getUnit(wsId, "a1")).intentIds).toEqual(["rx_tiers", "rx_pricing"]);
    const run = await store.get<CheckRun>(ws(wsId).check(checkRunId("a1", 2)));
    expect(run?.results.find((r) => r.check === "classification")?.status).toBe("pass");
    const event = (await auditLog(wsId)).find((e: AuditEvent) => e.action === "unit_edited");
    expect(event?.before).toMatchObject({ intentIds: ["rx_pricing"] });
    expect(event?.after).toMatchObject({ intentIds: ["rx_tiers", "rx_pricing"] });
  });

  it("removing every intent fails the classification check, so the unit cannot be submitted", async () => {
    const wsId = await withIntents({ a1: unit() });
    await editUnit(wsId, "a1", ACTORS.priya, { intentIds: [] });
    const run = await store.get<CheckRun>(ws(wsId).check(checkRunId("a1", 2)));
    expect(run?.results.find((r) => r.check === "classification")?.status).toBe("fail");
    expect((await httpError(submitUnit(wsId, "a1", ACTORS.priya))).status).toBe(409);
  });

  it("changing intents on a unit in review returns it to draft and drops the pending review", async () => {
    const wsId = await withIntents({ a1: unit() });
    await submitUnit(wsId, "a1", ACTORS.priya);
    await editUnit(wsId, "a1", ACTORS.priya, { intentIds: ["rx_tiers"] });
    expect((await getUnit(wsId, "a1")).status).toBe("draft");
    expect(await store.get<Review>(ws(wsId).review(reviewId("a1", 1, "peer")))).toBeNull();
  });

  it("refuses intents outside the workspace taxonomy and roles that cannot edit", async () => {
    const wsId = await withIntents({ a1: unit() });
    const bad = await httpError(editUnit(wsId, "a1", ACTORS.priya, { intentIds: ["made_up"] }));
    expect(bad).toMatchObject({ status: 400, message: GOVERNANCE_COPY.unknownIntent });
    expect((await httpError(editUnit(wsId, "a1", ACTORS.marcus, { intentIds: ["rx_tiers"] }))).status).toBe(403);
    expect((await getUnit(wsId, "a1")).version).toBe(1);
  });
});
