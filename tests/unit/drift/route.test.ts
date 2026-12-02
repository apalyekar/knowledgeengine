import { NextRequest } from "next/server";
import { fakeAi } from "@/lib/ai/fakeAi";
import { SESSION_COOKIE, signSession } from "@/lib/auth/session";
import { getMemoryStore } from "@/lib/db/memoryStore";
import { ws } from "@/lib/db/paths";
import type { AuditEvent, DriftAlert } from "@/lib/domain/schemas";
import { seedWorkspace } from "@/lib/workspace/seed";

const current = vi.hoisted(() => ({ wsId: "", showcase: false }));
vi.mock("@/lib/workspace/current", () => ({
  getCurrentWorkspace: async () => ({ wsId: current.wsId, created: false, showcase: current.showcase }),
}));

import { POST as simulate } from "@/app/api/internal/drift/simulate/route";

const SECRET = "drift route secret";
const store = getMemoryStore();
let n = 0;

function req(personaId: string, body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/internal/drift/simulate", {
    method: "POST",
    headers: { cookie: `${SESSION_COOKIE}=${signSession(personaId, SECRET)}`, host: "localhost", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(async () => {
  vi.stubEnv("SESSION_SECRET", SECRET);
  vi.stubEnv("STORE", "memory");
  vi.stubEnv("AI", "fake");
  fakeAi.reset();
  current.showcase = false;
  current.wsId = `w-drift-route-${++n}-${Date.now()}`;
  await seedWorkspace(current.wsId, "published");
});
afterEach(() => vi.unstubAllEnvs());

describe("POST /api/internal/drift/simulate", () => {
  it("lets the Author and the Admin simulate, and a repeat returns the same alert", async () => {
    let res = await simulate(req("priya", { sourceId: "rx-pricing" }));
    expect(res.status).toBe(200);
    const first = (await res.json()) as { alertId: string; alreadyApplied: boolean; affectedUnitIds: string[] };
    expect(first).toMatchObject({ alertId: "drift_rx-pricing_v2", alreadyApplied: false });
    expect(first.affectedUnitIds).toContain("u_rx-pricing_v1_1_en");
    res = await simulate(req("jordan", { sourceId: "rx-pricing" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ alertId: first.alertId, alreadyApplied: true });
    expect(await store.get<DriftAlert>(ws(current.wsId).driftAlert(first.alertId))).toMatchObject({ phase: "complete" });
  });

  it("refuses the shared showcase with the plain message", async () => {
    current.showcase = true;
    const res = await simulate(req("priya", { sourceId: "rx-pricing" }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Editing is turned off in the shared demo." });
  });

  it("refuses other roles with 403 and audits the denial", async () => {
    for (const persona of ["sam", "marcus", "dana", "alex"]) {
      const res = await simulate(req(persona, { sourceId: "rx-pricing" }));
      expect(res.status, persona).toBe(403);
    }
    await new Promise((r) => setTimeout(r, 10));
    const denied = await store.list<AuditEvent>(ws(current.wsId).audit(), [["action", "==", "denied"]]);
    expect(denied.length).toBeGreaterThanOrEqual(4);
  });

  it("answers 400 without a source and 404 for a source with no update", async () => {
    expect((await simulate(req("priya", {}))).status).toBe(400);
    expect((await simulate(req("priya", { sourceId: "no-such-document" }))).status).toBe(404);
    // A document with no newer saved version has nothing to apply.
    expect((await simulate(req("priya", { sourceId: "call-scripts" }))).status).toBe(409);
  });
});
