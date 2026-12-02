import { NextRequest } from "next/server";
import { SESSION_COOKIE, signSession } from "@/lib/auth/session";
import { INGEST_COPY } from "@/lib/copy/ingest";
import type { CheckRun } from "@/lib/domain/schemas";
import { ws } from "@/lib/db/paths";
import { auditLog, flag, getUnit, script, setup, store, unit } from "../governance/helpers";

const current = vi.hoisted(() => ({ wsId: "", showcase: false }));
vi.mock("@/lib/workspace/current", () => ({
  getCurrentWorkspace: async () => ({ wsId: current.wsId, created: false, showcase: current.showcase }),
}));

import { POST as runChecksRoute } from "@/app/api/internal/units/[id]/checks/route";
import { GET as readinessRoute } from "@/app/api/internal/sources/[id]/readiness/route";
import { POST as editRoute } from "@/app/api/internal/units/[id]/edit/route";
import { POST as mergeRoute } from "@/app/api/internal/merge/route";
import { GET as jobsRoute } from "@/app/api/internal/ingest/route";

const SECRET = "studio route secret";

function req(personaId: string, method = "POST", body: unknown = {}): NextRequest {
  return new NextRequest("http://localhost/api/internal/x", {
    method,
    headers: { cookie: `${SESSION_COOKIE}=${signSession(personaId, SECRET)}`, host: "localhost", "content-type": "application/json" },
    ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
  });
}
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.stubEnv("SESSION_SECRET", SECRET);
  current.showcase = false;
});
afterEach(() => vi.unstubAllEnvs());

describe("run checks route", () => {
  it("runs the seven checks for an author, saves the run and writes an audit event", async () => {
    current.wsId = await setup({ a1: unit() });
    const res = await runChecksRoute(req("priya"), ctx("a1"));
    expect(res.status).toBe(200);
    const run = (await res.json()) as CheckRun;
    expect(run.results).toHaveLength(7);
    expect(run.targetId).toBe("a1");
    const events = await auditLog(current.wsId);
    expect(events.some((e) => e.action === "checks_run" && e.targetId === "a1" && e.actorId === "priya")).toBe(true);
  });

  it("refuses a role without the run checks permission with an audited 403", async () => {
    current.wsId = await setup({ a1: unit() });
    const res = await runChecksRoute(req("marcus"), ctx("a1"));
    expect(res.status).toBe(403);
    expect((await auditLog(current.wsId)).some((e) => e.action === "denied" && e.actorId === "marcus")).toBe(true);
  });

  it("rejects the shared showcase", async () => {
    current.wsId = await setup({ a1: unit() });
    current.showcase = true;
    const res = await runChecksRoute(req("priya"), ctx("a1"));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: INGEST_COPY.showcase });
  });

  it("returns 404 for an unknown unit", async () => {
    current.wsId = await setup();
    const res = await runChecksRoute(req("priya"), ctx("missing"));
    expect(res.status).toBe(404);
  });
});

describe("source readiness route", () => {
  it("returns per check counts across the source's units", async () => {
    current.wsId = await setup({ a1: unit(), a2: unit() });
    await runChecksRoute(req("priya"), ctx("a1"));
    const res = await readinessRoute(req("priya", "GET"), ctx("src1"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { checked: number; byCheck: Record<string, { pass: number; warn: number; fail: number }> };
    expect(body.checked).toBe(1);
    const total = Object.values(body.byCheck.phi).reduce((a, b) => a + b, 0);
    expect(total).toBe(1);
  });

  it("refuses roles that can't ingest and returns 404 for an unknown source", async () => {
    current.wsId = await setup();
    expect((await readinessRoute(req("sam", "GET"), ctx("src1"))).status).toBe(403);
    expect((await readinessRoute(req("priya", "GET"), ctx("nope"))).status).toBe(404);
  });
});

describe("edit route with intent tags", () => {
  const intent = { domain: "Pharmacy", topic: "Pricing", subtopic: "Tiers", label: "Drug tiers", exampleQuestions: [] };

  it("saves the Author's intents on a new draft version", async () => {
    current.wsId = await setup({ a1: unit() });
    await store.set(ws(current.wsId).intent("rx_tiers"), intent);
    const res = await editRoute(req("priya", "POST", { intentIds: ["rx_tiers"] }), ctx("a1"));
    expect(res.status).toBe(200);
    expect(await getUnit(current.wsId, "a1")).toMatchObject({ intentIds: ["rx_tiers"], version: 2, status: "draft" });
  });

  it("refuses the showcase and roles that cannot edit", async () => {
    current.wsId = await setup({ a1: unit() });
    await store.set(ws(current.wsId).intent("rx_tiers"), intent);
    expect((await editRoute(req("marcus", "POST", { intentIds: ["rx_tiers"] }), ctx("a1"))).status).toBe(403);
    current.showcase = true;
    const res = await editRoute(req("priya", "POST", { intentIds: ["rx_tiers"] }), ctx("a1"));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: INGEST_COPY.showcase });
    expect((await getUnit(current.wsId, "a1")).intentIds).toEqual(["rx_pricing"]);
  });
});

describe("Author merge decisions (spec 6.1)", () => {
  it("lets the Author merge a flagged pair of articles", async () => {
    current.wsId = await setup({
      a: unit({ updatedAt: "2026-06-01T00:00:00.000Z" }),
      b: unit(),
    });
    await flag(current.wsId, "b", "a");
    const res = await mergeRoute(req("priya", "POST", { canonicalId: "a", retiredId: "b" }));
    expect(res.status).toBe(200);
    expect((await getUnit(current.wsId, "b")).status).toBe("retired");
  });

  it("refuses the Author on a script pair with an audited 403, because Legal chooses the canonical script", async () => {
    current.wsId = await setup({
      s1: script(["Prices may change."], { updatedAt: "2026-06-01T00:00:00.000Z" }),
      s2: script(["Prices can change."]),
    });
    await flag(current.wsId, "s2", "s1");
    const res = await mergeRoute(req("priya", "POST", { canonicalId: "s1", retiredId: "s2" }));
    expect(res.status).toBe(403);
    expect((await getUnit(current.wsId, "s2")).status).toBe("draft");
    expect((await auditLog(current.wsId)).some((e) => e.action === "denied" && e.actorId === "priya")).toBe(true);
  });
});

describe("recent ingest jobs route", () => {
  it("lists jobs newest first for roles that can ingest", async () => {
    current.wsId = await setup();
    const base = { fileName: "a.md", steps: [], status: "running", gcsUri: "g", interrupted: false, updatedAt: new Date().toISOString() };
    await store.set(ws(current.wsId).ingestJob("j1"), { ...base, id: "j1", createdAt: "2026-01-01T00:00:00.000Z" });
    await store.set(ws(current.wsId).ingestJob("j2"), { ...base, id: "j2", fileName: "b.md", createdAt: "2026-01-02T00:00:00.000Z" });
    const res = await jobsRoute(req("priya", "GET"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { jobs: { id: string; fileName: string; resumable: boolean }[] };
    expect(body.jobs.map((j) => j.id)).toEqual(["j2", "j1"]);
    expect(body.jobs[0]).toMatchObject({ fileName: "b.md", resumable: false });
    expect((await jobsRoute(req("sam", "GET"))).status).toBe(403);
  });
});
