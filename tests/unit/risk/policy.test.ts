import { NextRequest } from "next/server";
import { SESSION_COOKIE, signSession } from "@/lib/auth/session";
import { RISK_COPY } from "@/lib/copy/risk";
import { INGEST_COPY } from "@/lib/copy/ingest";
import { getMemoryStore } from "@/lib/db/memoryStore";
import { ws } from "@/lib/db/paths";
import type { AuditEvent } from "@/lib/domain/schemas";
import type { Actor } from "@/lib/governance/common";
import { decidePolicy, getActivePolicy, invalidateRiskPolicyCache, proposePolicy, type StoredRiskPolicy } from "@/lib/risk/policy";
import { ruleTier } from "@/lib/risk/rules";
import { loadSeed, resetWorkspace, seedWorkspace } from "@/lib/workspace/seed";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { WorkspaceDoc } from "@/lib/workspace/workspace";
import { workspacePath } from "@/lib/db/paths";

const current = vi.hoisted(() => ({ wsId: "", showcase: false }));
vi.mock("@/lib/workspace/current", () => ({
  getCurrentWorkspace: async () => ({ wsId: current.wsId, created: false, showcase: current.showcase }),
}));

import { POST as proposeRoute } from "@/app/api/internal/risk-policy/propose/route";
import { POST as decideRoute } from "@/app/api/internal/risk-policy/decide/route";

const store = getMemoryStore();
const SECRET = "risk policy route secret";
const jordan: Actor = { personaId: "jordan", role: "admin" };
const dana: Actor = { personaId: "dana", role: "legal" };
const marcus: Actor = { personaId: "marcus", role: "reviewer" };

let n = 0;
async function seeded(): Promise<string> {
  process.env.STORE = "memory";
  process.env.AI = "fake";
  const wsId = `w-riskpol-${++n}-${Date.now()}`;
  await store.set<WorkspaceDoc>(workspacePath(wsId), { createdAt: "2026-11-01T00:00:00.000Z", lastSeenAt: "2026-11-01T00:00:00.000Z" });
  await seedWorkspace(wsId, "initial");
  return wsId;
}

const auditLog = (wsId: string) => store.list<AuditEvent>(ws(wsId).audit());

async function status(p: Promise<unknown>): Promise<number> {
  try {
    await p;
    return 200;
  } catch (e) {
    return (e as { status?: number }).status ?? 500;
  }
}

/** A proposal that adds one English appeal phrase. */
async function addPhrase(wsId: string, phrase: string, baseVersion = 1) {
  const active = await getActivePolicy(wsId);
  const rules = active.rules.map((r) => (r.category === "appeal" && r.language === "en" ? { ...r, phrases: [...r.phrases, phrase] } : r));
  return proposePolicy(wsId, jordan, { baseVersion, rules });
}

function req(personaId: string, body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/internal/risk-policy/x", {
    method: "POST",
    headers: { cookie: `${SESSION_COOKIE}=${signSession(personaId, SECRET)}`, host: "localhost", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.stubEnv("SESSION_SECRET", SECRET);
  current.showcase = false;
});
afterEach(() => vi.unstubAllEnvs());

describe("committed seed", () => {
  it("embeds the same policy as seed/riskPolicy.json in every seed state", async () => {
    const { version, ...source } = JSON.parse(readFileSync(path.join(process.cwd(), "seed", "riskPolicy.json"), "utf8")) as { version: number };
    for (const state of ["initial", "published"] as const) {
      expect((await loadSeed(state)).docs[`riskPolicy/${version}`], state).toEqual(source);
    }
    expect((source as { categoryMap: Record<string, { routeTo: string }> }).categoryMap.unclassified).toMatchObject({ routeTo: "Supervisor" });
  });
});

describe("getActivePolicy", () => {
  it("returns the seeded approved policy with its version", async () => {
    const wsId = await seeded();
    const p = await getActivePolicy(wsId);
    expect(p.version).toBe(1);
    expect(p.status).toBe("approved");
    expect(ruleTier("I don't see the point in going on", p, "en")?.tier).toBe("R4");
  });

  it("serves from cache until invalidated", async () => {
    const wsId = await seeded();
    const first = await getActivePolicy(wsId);
    const spy = vi.spyOn(store, "list");
    expect(await getActivePolicy(wsId)).toBe(first);
    expect(spy).not.toHaveBeenCalled();
    invalidateRiskPolicyCache(wsId);
    await getActivePolicy(wsId);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it("falls back to the committed policy, flagged, when the workspace has none", async () => {
    const wsId = `w-riskpol-empty-${++n}`;
    const p = await getActivePolicy(wsId);
    expect(p.fallback).toBe(true);
    expect(ruleTier("I want to die", p, "en")?.tier).toBe("R4");
  });
});

describe("proposePolicy and decidePolicy (acceptance 22f)", () => {
  it("refuses a Reviewer's proposal with an audited 403", async () => {
    const wsId = await seeded();
    expect(await status(proposePolicy(wsId, marcus, { baseVersion: 1, rules: (await getActivePolicy(wsId)).rules }))).toBe(403);
    expect((await auditLog(wsId)).some((e) => e.action === "denied" && e.actorId === "marcus")).toBe(true);
  });

  it("refuses an Admin approving their own proposal", async () => {
    const wsId = await seeded();
    const proposal = await addPhrase(wsId, "contest the denial");
    expect(await status(decidePolicy(wsId, jordan, { version: proposal.version, decision: "approved" }))).toBe(403);
    expect((await getActivePolicy(wsId)).version).toBe(1);
  });

  it("refuses Legal approving a proposal they made", async () => {
    const wsId = await seeded();
    const proposal = await addPhrase(wsId, "contest the denial");
    await store.update(ws(wsId).riskPolicy(proposal.version), { proposedBy: "dana" });
    expect(await status(decidePolicy(wsId, dana, { version: proposal.version, decision: "approved" }))).toBe(403);
    expect((await auditLog(wsId)).some((e) => e.action === "denied" && e.actorId === "dana")).toBe(true);
  });

  it("activates the new version only after Legal approves, and audits both steps", async () => {
    const wsId = await seeded();
    const proposal = await addPhrase(wsId, "contest the denial");
    expect(proposal).toMatchObject({ version: 2, status: "in_review", baseVersion: 1, proposedBy: "jordan" });

    // Pending: not active, the rule does not fire yet.
    let active = await getActivePolicy(wsId);
    expect(active.version).toBe(1);
    expect(ruleTier("I want to contest the denial", active, "en")).toBeNull();

    const approved = await decidePolicy(wsId, dana, { version: 2, decision: "approved" });
    expect(approved.status).toBe("approved");
    expect(approved.approvals.at(-1)).toMatchObject({ by: "dana", role: "legal" });

    active = await getActivePolicy(wsId);
    expect(active.version).toBe(2);
    expect(ruleTier("I want to contest the denial", active, "en")).toMatchObject({ tier: "R3", category: "appeal" });
    expect((await store.get<StoredRiskPolicy>(ws(wsId).riskPolicy(1)))!.status).toBe("retired");

    const actions = (await auditLog(wsId)).map((e) => e.action);
    expect(actions).toEqual(expect.arrayContaining(["risk_policy_proposed", "risk_policy_approved"]));
  });

  it("keeps the active version when Legal rejects, and requires a comment", async () => {
    const wsId = await seeded();
    const proposal = await addPhrase(wsId, "contest the denial");
    expect(await status(decidePolicy(wsId, dana, { version: proposal.version, decision: "rejected" }))).toBe(400);
    const rejected = await decidePolicy(wsId, dana, { version: proposal.version, decision: "rejected", comment: "Too broad." });
    expect(rejected.status).toBe("retired");
    expect((await getActivePolicy(wsId)).version).toBe(1);
    expect((await auditLog(wsId)).some((e) => e.action === "risk_policy_rejected")).toBe(true);
    // A new proposal is possible again.
    expect((await addPhrase(wsId, "dispute the denial")).version).toBe(3);
  });

  it("refuses a proposal built on a version that is no longer active", async () => {
    const wsId = await seeded();
    await addPhrase(wsId, "contest the denial");
    await decidePolicy(wsId, dana, { version: 2, decision: "approved" });
    expect(await status(addPhrase(wsId, "dispute the denial", 1))).toBe(409);
    expect((await addPhrase(wsId, "dispute the denial", 2)).version).toBe(3);
  });

  it("allows one waiting proposal at a time", async () => {
    const wsId = await seeded();
    await addPhrase(wsId, "contest the denial");
    expect(await status(addPhrase(wsId, "dispute the denial"))).toBe(409);
  });

  it("refuses to decide a version that is not waiting", async () => {
    const wsId = await seeded();
    expect(await status(decidePolicy(wsId, dana, { version: 1, decision: "approved" }))).toBe(409);
    expect(await status(decidePolicy(wsId, dana, { version: 9, decision: "approved" }))).toBe(404);
  });

  it("refuses a proposal that would remove urgent safety rules or leave a category unmapped", async () => {
    const wsId = await seeded();
    const active = await getActivePolicy(wsId);
    const noSafety = active.rules.filter((r) => !(r.tier === "R4" && r.language === "es"));
    expect(await status(proposePolicy(wsId, jordan, { baseVersion: 1, rules: noSafety }))).toBe(400);
    const unmapped = [...active.rules, { tier: "R3" as const, category: "mystery", language: "en" as const, phrases: ["mystery"] }];
    expect(await status(proposePolicy(wsId, jordan, { baseVersion: 1, rules: unmapped }))).toBe(400);
    const blank = [...active.rules, { tier: "R3" as const, category: "appeal", language: "en" as const, phrases: [" ?! "] }];
    expect(await status(proposePolicy(wsId, jordan, { baseVersion: 1, rules: blank }))).toBe(400);
    expect(await status(proposePolicy(wsId, jordan, { baseVersion: 1 }))).toBe(400);
    const { unclassified: _dropped, ...noPerson } = active.categoryMap;
    void _dropped;
    expect(await status(proposePolicy(wsId, jordan, { baseVersion: 1, categoryMap: noPerson }))).toBe(400);
  });

  it("a reset brings back the seeded policy even after a cached approval", async () => {
    const wsId = await seeded();
    await addPhrase(wsId, "contest the denial");
    await decidePolicy(wsId, dana, { version: 2, decision: "approved" });
    expect((await getActivePolicy(wsId)).version).toBe(2);
    await resetWorkspace(wsId, jordan);
    expect((await getActivePolicy(wsId)).version).toBe(1);
  });
});

describe("risk policy routes", () => {
  it("lets Jordan propose and Dana approve through the API", async () => {
    current.wsId = await seeded();
    const rules = (await getActivePolicy(current.wsId)).rules.map((r) =>
      r.category === "fraud" && r.language === "en" ? { ...r, phrases: [...r.phrases, "scam call"] } : r,
    );
    let res = await proposeRoute(req("jordan", { baseVersion: 1, rules }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ version: 2, status: "in_review" });
    res = await decideRoute(req("jordan", { version: 2, decision: "approved" }));
    expect(res.status).toBe(403);
    res = await decideRoute(req("dana", { version: 2, decision: "approved" }));
    expect(res.status).toBe(200);
    expect((await getActivePolicy(current.wsId)).version).toBe(2);
  });

  it("refuses a Reviewer at the route with 403", async () => {
    current.wsId = await seeded();
    const res = await proposeRoute(req("marcus", { baseVersion: 1, rules: [] }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: RISK_COPY.notAllowed });
  });

  it("rejects malformed bodies with 400", async () => {
    current.wsId = await seeded();
    expect((await proposeRoute(req("jordan", { baseVersion: "one" }))).status).toBe(400);
    expect((await decideRoute(req("dana", { version: 2, decision: "maybe" }))).status).toBe(400);
  });

  it("shows the shared demo message in the showcase whatever the role", async () => {
    current.wsId = await seeded();
    current.showcase = true;
    for (const res of [
      await proposeRoute(req("jordan", { baseVersion: 1 })),
      await proposeRoute(req("marcus", { baseVersion: 1 })),
      await decideRoute(req("dana", { version: 2, decision: "approved" })),
      await decideRoute(req("sam", { version: 2, decision: "approved" })),
    ]) {
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: INGEST_COPY.showcase });
    }
    expect((await auditLog(current.wsId)).some((e) => e.action === "denied")).toBe(false);
  });
});
