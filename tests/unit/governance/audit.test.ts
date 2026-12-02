import { requireAction } from "@/lib/auth/guard";
import * as auditModule from "@/lib/governance/audit";
import { AUDIT_ACTIONS, audit } from "@/lib/governance/audit";
import { auditLog, setup } from "./helpers";

describe("audit", () => {
  it("lists every governance action under one constant, with values equal to keys", () => {
    for (const name of [
      "ingest_started",
      "ingest_completed",
      "ingest_stopped",
      "ingest_override",
      "denied",
      "unit_submitted",
      "review_approved",
      "review_changes_requested",
      "review_rejected",
      "unit_published",
      "unit_edited",
      "units_merged",
      "conflict_resolved",
      "demo_state_loaded",
    ]) {
      expect(AUDIT_ACTIONS).toHaveProperty(name, name);
    }
    for (const [k, v] of Object.entries(AUDIT_ACTIONS)) expect(v).toBe(k);
  });

  it("appends events with fresh ids and a timestamp, and offers no update or delete", async () => {
    const wsId = await setup();
    const event = { actorId: "priya", actorRole: "author", action: "unit_edited", targetType: "unit", targetId: "u1", before: null, after: null };
    await audit(wsId, event);
    await audit(wsId, event);
    const log = await auditLog(wsId);
    expect(log).toHaveLength(2);
    expect(new Set(log.map((e) => e.id)).size).toBe(2);
    expect(log.every((e) => typeof e.at === "string")).toBe(true);
    const exported = Object.keys(auditModule);
    expect(exported.some((k) => /update|delete|remove/i.test(k))).toBe(false);
  });

  it("writes a denied event when a route check refuses an action in a workspace", async () => {
    const wsId = await setup();
    const session = { personaId: "sam", role: "advocate" as const, exp: 0 };
    expect(() => requireAction(session, "runEvals", { wsId })).toThrow();
    await vi.waitFor(async () => {
      const denied = (await auditLog(wsId)).filter((e) => e.action === "denied");
      expect(denied).toHaveLength(1);
      expect(denied[0]).toMatchObject({ actorId: "sam", actorRole: "advocate", targetType: "action", targetId: "runEvals" });
    });
  });

  it("skips the denied event when no workspace is known", async () => {
    const session = { personaId: "sam", role: "advocate" as const, exp: 0 };
    expect(() => requireAction(session, "runEvals")).toThrow();
  });
});
