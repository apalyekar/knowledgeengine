import { ACTIONS, can } from "@/lib/auth/permissions";
import { OWNER_PERSONA, PERSONAS, ROLES, demoPersonaById, personaById, personaByUsername } from "@/lib/auth/personas";
import { GOVERNANCE_COPY } from "@/lib/copy/governance";
import { REVIEW_SCREEN } from "@/lib/copy/studio";
import { decisionBlock } from "@/lib/studio/decisionBlock";
import { NAV } from "@/lib/copy/shell";
import { ws, workspacePath } from "@/lib/db/paths";
import type { Review } from "@/lib/domain/schemas";
import type { Actor } from "@/lib/governance/common";
import { decide, reviewId } from "@/lib/governance/reviews";
import { editUnit, publishUnit, submitUnit } from "@/lib/governance/workflow";
import { NAV_GROUPS, navForRole } from "@/lib/nav";
import { decidePolicy, getActivePolicy, proposePolicy } from "@/lib/risk/policy";
import { seedWorkspace } from "@/lib/workspace/seed";
import type { WorkspaceDoc } from "@/lib/workspace/workspace";
import { ACTORS, auditLog, getUnit, httpError, script, setup, store, unit } from "./helpers";

/**
 * The owner holds every permission (owner decision 2026-12-01) as a distinct person, "owner", so the two person
 * rules still apply to the owner as to anyone else.
 */
const OWNER: Actor = { personaId: "owner", role: "owner" };
const JORDAN: Actor = { personaId: "jordan", role: "admin" };
const approve = { decision: "approved" as const };
const attest = { decision: "approved" as const, attestation: true };

describe("owner permissions", () => {
  it("hold every action and show every navigation item, Visitors included", () => {
    for (const action of ACTIONS) expect(can("owner", action)).toBe(true);
    const all = NAV_GROUPS.flatMap((g) => g.items.map((i) => NAV.items[i.key]));
    expect(navForRole("owner", { owner: true }).flatMap((g) => g.items.map((i) => NAV.items[i.key]))).toEqual(all);
  });

  it("leave every demo role's permissions as they were", () => {
    // The admin still cannot approve or edit, and each approver still holds only their own stage.
    expect(can("admin", "approveLegal")).toBe(false);
    expect(can("admin", "editDraft")).toBe(false);
    expect(can("legal", "approveClinical")).toBe(false);
    expect(can("reviewer", "approveLegal")).toBe(false);
    expect(ROLES).not.toContain("owner");
  });

  it("use a persona of their own that is never offered or typed to sign in", () => {
    expect(personaById("owner")).toBe(OWNER_PERSONA);
    expect(OWNER_PERSONA).toMatchObject({ id: "owner", name: "Owner", role: "owner" });
    expect(PERSONAS.some((p) => p.id === "owner")).toBe(false);
    expect(demoPersonaById("owner")).toBeUndefined();
    expect(personaByUsername("")).toBeUndefined();
    expect(personaByUsername("owner")).toBeUndefined();
  });
});

describe("owner approvals keep separation of duties", () => {
  it("approve at the Legal and Clinical stages on a version someone else wrote, one stage each", async () => {
    const wsId = await setup({ c1: script(["Call 911 now."], { regulatedClass: "clinical" }), l1: script(["Prices may change."]) });
    // Clinical path: peer, clinical, legal. Marcus decides peer; the owner takes clinical; Dana takes legal.
    await submitUnit(wsId, "c1", ACTORS.priya);
    await decide(wsId, "c1", ACTORS.marcus, approve);
    expect((await decide(wsId, "c1", OWNER, approve)).status).toBe("in_review");
    expect((await store.get<Review>(ws(wsId).review(reviewId("c1", 1, "clinical")))))?.toMatchObject({ decidedBy: "owner" });
    await decide(wsId, "c1", ACTORS.dana, attest);

    // Legal path: Marcus peer, owner legal (with the attestation).
    await submitUnit(wsId, "l1", ACTORS.priya);
    await decide(wsId, "l1", ACTORS.marcus, approve);
    expect((await decide(wsId, "l1", OWNER, attest)).status).toBe("approved");

    const events = (await auditLog(wsId)).filter((e) => e.actorId === "owner" && e.action === "review_approved");
    expect(events.map((e) => e.actorRole).sort()).toEqual(["clinical", "legal"]);

    // The owner publishes as the final approver of l1; the entry names the final stage's role.
    await publishUnit(wsId, "l1", OWNER);
    expect((await auditLog(wsId)).find((e) => e.actorId === "owner" && e.action === "unit_published")?.actorRole).toBe("legal");
  });

  it("refuse a second stage of the same version", async () => {
    const wsId = await setup({ c1: script(["Call 911 now."], { regulatedClass: "clinical" }) });
    await submitUnit(wsId, "c1", ACTORS.priya);
    await decide(wsId, "c1", OWNER, approve);
    const e = await httpError(decide(wsId, "c1", OWNER, approve));
    expect(e).toMatchObject({ status: 403, message: GOVERNANCE_COPY.oneStagePerPerson });
    expect((await getUnit(wsId, "c1")).status).toBe("in_review");
    expect((await auditLog(wsId)).some((a) => a.action === "denied" && a.actorId === "owner")).toBe(true);
  });

  it("refuse approving a version the owner edited or submitted", async () => {
    const wsId = await setup({ a1: unit() });
    await editUnit(wsId, "a1", OWNER, { title: "Copays, edited by the owner" });
    await submitUnit(wsId, "a1", OWNER);
    const e = await httpError(decide(wsId, "a1", OWNER, approve));
    expect(e).toMatchObject({ status: 403, message: GOVERNANCE_COPY.ownWork });
    // Another person may approve it; the owner's work is not Jordan's.
    expect((await decide(wsId, "a1", ACTORS.marcus, approve)).status).toBe("approved");
    const edited = (await auditLog(wsId)).find((a) => a.action === "unit_edited");
    expect(edited).toMatchObject({ actorId: "owner", actorRole: "author" });
  });
});

describe("owner risk policy changes keep the same person rule", () => {
  let n = 0;
  async function seeded(): Promise<string> {
    process.env.STORE = "memory";
    process.env.AI = "fake";
    const wsId = `w-owner-policy-${++n}-${Date.now()}`;
    await store.set<WorkspaceDoc>(workspacePath(wsId), { createdAt: "2026-11-01T00:00:00.000Z", lastSeenAt: "2026-11-01T00:00:00.000Z" });
    await seedWorkspace(wsId, "initial");
    return wsId;
  }
  async function propose(wsId: string, actor: Actor) {
    const active = await getActivePolicy(wsId);
    const rules = active.rules.map((r) => (r.category === "appeal" && r.language === "en" ? { ...r, phrases: [...r.phrases, "contest the denial"] } : r));
    return proposePolicy(wsId, actor, { baseVersion: 1, rules });
  }

  it("lets the owner propose but not approve their own proposal", async () => {
    const wsId = await seeded();
    const proposal = await propose(wsId, OWNER);
    expect(proposal.proposedBy).toBe("owner");
    expect(await httpError(decidePolicy(wsId, OWNER, { version: proposal.version, decision: "approved" }))).toMatchObject({ status: 403 });
    expect((await getActivePolicy(wsId)).version).toBe(1);
    const proposed = (await auditLog(wsId)).find((e) => e.action === "risk_policy_proposed");
    expect(proposed).toMatchObject({ actorId: "owner", actorRole: "admin" });
  });

  it("lets the owner approve a proposal by Jordan, a different person", async () => {
    const wsId = await seeded();
    const proposal = await propose(wsId, JORDAN);
    const approved = await decidePolicy(wsId, OWNER, { version: proposal.version, decision: "approved" });
    expect(approved.status).toBe("approved");
    expect((await auditLog(wsId)).find((e) => e.action === "risk_policy_approved")).toMatchObject({ actorId: "owner", actorRole: "legal" });
  });
});

describe("review page decision block", () => {
  type Detail = Parameters<typeof decisionBlock>[0];
  const detail = (over: Partial<Detail> = {}): Detail =>
    ({
      unit: { ...unit({ regulatedClass: "clinical", status: "in_review" }), id: "c1" },
      stages: ["peer", "clinical"],
      stage: "clinical",
      reviews: { peer: { decidedBy: "marcus", decision: "approved" }, clinical: { requestedBy: "priya" } },
      versions: [{ version: 1, createdBy: "priya" }],
      ...over,
    }) as unknown as Detail;

  it("lets the owner decide a stage on someone else's version", () => {
    expect(decisionBlock(detail(), OWNER)).toBeNull();
  });

  it("disables the panel with a plain reason when the owner already decided another stage", () => {
    const d = detail({ reviews: { peer: { decidedBy: "owner", decision: "approved" }, clinical: { requestedBy: "priya" } } } as Partial<Detail>);
    expect(decisionBlock(d, OWNER)).toBe(REVIEW_SCREEN.oneStagePerPerson);
  });

  it("keeps the two person rule for the owner's own version", () => {
    expect(decisionBlock(detail({ versions: [{ version: 1, createdBy: "owner" }] } as Partial<Detail>), OWNER)).toBe(REVIEW_SCREEN.ownWork);
  });

  it("is unchanged for demo personas", () => {
    expect(decisionBlock(detail(), ACTORS.lena)).toBeNull();
    expect(decisionBlock(detail(), JORDAN)).toBe(REVIEW_SCREEN.notYourStage("clinical approval"));
  });
});
