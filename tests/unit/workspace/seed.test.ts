import { readFileSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { fakeEmbedding } from "@/lib/ai/fakeAi";
import { SESSION_COOKIE, signSession } from "@/lib/auth/session";
import { unitText } from "@/lib/checks/text";
import { getMemoryStore } from "@/lib/db/memoryStore";
import { usagePath, workspacePath, ws } from "@/lib/db/paths";
import type { AuditEvent, CheckRun, DriftAlert, Edge, Gap, Review, Unit, UnitVersion } from "@/lib/domain/schemas";
import { pendingChange } from "@/lib/drift/apply";
import { reviewQueue } from "@/lib/studio/data";
import type { Actor } from "@/lib/governance/common";
import { PUBLIC_PAGES, WORKSPACE_COPY } from "@/lib/copy/shell";
import { MemoryStore } from "@/lib/db/memoryStore";
import { deleteWorkspaceOriginals, getOriginal, putOriginal } from "@/lib/storage/blobStore";
import { loadSeed, RESEED_LEASE_MS, resetWorkspace, seedWorkspace, skipToPublished } from "@/lib/workspace/seed";
import { dayKey } from "@/lib/workspace/usage";
import { cleanupIdleWorkspaces, ensureWorkspace, SHOWCASE_ID, type WorkspaceDoc } from "@/lib/workspace/workspace";

const current = vi.hoisted(() => ({ wsId: "", showcase: false }));
vi.mock("@/lib/workspace/current", () => ({
  getCurrentWorkspace: async () => ({ wsId: current.wsId, created: false, showcase: current.showcase }),
}));

import { POST as resetRoute } from "@/app/api/internal/workspace/reset/route";
import { POST as skipRoute } from "@/app/api/internal/workspace/skip/route";

const store = getMemoryStore();
const SECRET = "workspace seed secret";
const jordan: Actor = { personaId: "jordan", role: "admin" };
const priya: Actor = { personaId: "priya", role: "author" };
const sam: Actor = { personaId: "sam", role: "advocate" };

let n = 0;
const newWs = () => `seedtest${++n}x${Date.now()}`;
const units = (wsId: string) => store.list<Unit>(ws(wsId).units());
/** The seed's sample History events (decision log 2026-12-01), by id: the same in every seeded workspace. */
const SEEDED_AUDIT = new Set(
  (["initial", "published"] as const).flatMap((s) =>
    Object.keys((JSON.parse(readFileSync(path.join(process.cwd(), "seed", "generated", `${s}.json`), "utf8")) as { docs: Record<string, unknown> }).docs)
      .filter((k) => k.startsWith("audit/"))
      .map((k) => k.slice("audit/".length)),
  ),
);
/** Events written while the test ran, without the seed's own. */
const auditLog = async (wsId: string) => (await store.list<AuditEvent>(ws(wsId).audit())).filter((e) => !SEEDED_AUDIT.has(e.id));
const fromSource = (u: Unit, sourceId: string) => u.sourceRefs.some((r) => r.sourceId === sourceId);

function req(personaId: string): NextRequest {
  return new NextRequest("http://localhost/api/internal/workspace/x", {
    method: "POST",
    headers: { cookie: `${SESSION_COOKIE}=${signSession(personaId, SECRET)}`, host: "localhost" },
  });
}

beforeEach(() => {
  vi.stubEnv("STORE", "memory");
  vi.stubEnv("AI", "fake");
  vi.stubEnv("SESSION_SECRET", SECRET);
  current.showcase = false;
});
afterEach(() => vi.unstubAllEnvs());

describe("seedWorkspace", () => {
  it("initial: the refill task is retrievable and no Rx pricing unit exists", async () => {
    const wsId = newWs();
    await seedWorkspace(wsId, "initial");
    const all = await units(wsId);
    const refill = all.filter((u) => u.type === "task" && fromSource(u, "refill-procedure"));
    expect(refill.some((u) => u.language === "en" && u.retrievable && u.servingState === "live")).toBe(true);
    expect(refill.some((u) => u.language === "es" && u.retrievable)).toBe(true);
    expect(all.some((u) => fromSource(u, "rx-pricing"))).toBe(false);
    expect(await store.get(ws(wsId).source("rx-pricing"))).toBeNull();
    expect(await store.get(ws(wsId).source("vendor-faq"))).toBeNull();
  });

  it("initial: the risk scripts and tasks named by the risk policy are published in English and Spanish", async () => {
    const wsId = newWs();
    await seedWorkspace(wsId, "initial");
    const policy = await store.get<{ categoryMap: Record<string, { scriptUnitId: string; taskUnitId?: string }> }>(
      ws(wsId).riskPolicy(1),
    );
    expect(policy).not.toBeNull();
    const ids = Object.values(policy!.categoryMap).flatMap((c) => [c.scriptUnitId, ...(c.taskUnitId ? [c.taskUnitId] : [])]);
    expect(ids.length).toBeGreaterThanOrEqual(10);
    for (const id of ids) {
      for (const lang of ["en", "es"]) {
        const u = await store.get<Unit>(ws(wsId).unit(id.replace(/_en$/, `_${lang}`)));
        expect(u, id).not.toBeNull();
        expect(u!.retrievable && u!.servingState === "live", id).toBe(true);
      }
    }
    const safety = await store.get<Unit>(ws(wsId).unit("u_safety_crisis_en"));
    expect(safety!.regulatedClass).toBe("clinical");
    expect(safety!.published!.approvedTextHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("published: the Rx pricing article is retrievable and live in both languages", async () => {
    const wsId = newWs();
    await seedWorkspace(wsId, "published");
    const rx = (await units(wsId)).filter((u) => fromSource(u, "rx-pricing"));
    for (const lang of ["en", "es"]) {
      expect(rx.some((u) => u.type === "article" && u.language === lang && u.retrievable && u.servingState === "live")).toBe(
        true,
      );
    }
    // The near duplicate disclaimer pair was merged: one of the two is retired with a duplicate_of edge.
    const retired = (await units(wsId)).filter((u) => u.status === "retired");
    expect(retired.length).toBeGreaterThan(0);
    const edges = await store.list<{ type: string }>(ws(wsId).edges());
    expect(edges.some((e) => e.type === "duplicate_of")).toBe(true);
  });

  it("uses free local embeddings with fake AI and moves dates to now", async () => {
    const wsId = newWs();
    const now = new Date();
    await seedWorkspace(wsId, "initial", store, now);
    const u = (await units(wsId)).find((x) => x.published)!;
    expect(u.published!.embedding).toEqual(fakeEmbedding(u.published!.searchText));
    expect(u.draftEmbedding).toEqual(fakeEmbedding(unitText(u)));
    expect(Date.parse(u.reviewBy)).toBeGreaterThan(now.getTime());
    // Generation took minutes, so seeded events land in the minutes just before now, in their original order.
    expect(Date.parse(u.createdAt)).toBeLessThanOrEqual(now.getTime());
    expect(Date.parse(u.createdAt)).toBeGreaterThan(now.getTime() - 86_400_000);
    expect(await store.get(usagePath(`${dayKey()}_${wsId}`))).toBeNull();
  });

  it("keeps the real embeddings with live AI", async () => {
    vi.stubEnv("AI", "live");
    vi.stubEnv("GCP_PROJECT_ID", "test-project");
    const wsId = newWs();
    await seedWorkspace(wsId, "initial");
    const seed = await loadSeed("initial");
    const [rel] = Object.keys(seed.docs).filter((k) => /^units\/[^/]+$/.test(k) && (seed.docs[k] as Unit).published);
    const saved = await store.get<Unit>(`${workspacePath(wsId)}/${rel}`);
    expect(saved!.published!.embedding).toEqual((seed.docs[rel] as Unit).published!.embedding);
  });
});

describe("sample activity (scripts/add-sample-activity.ts)", () => {
  for (const state of ["initial", "published"] as const) {
    it(`${state}: links, a duplicate, a document change, gaps, versions and reviews at every stage`, async () => {
      const wsId = newWs();
      await seedWorkspace(wsId, state);
      const p = ws(wsId);
      const all = new Map((await units(wsId)).map((u) => [u.id, u]));

      // Reviewed links between live pieces, and uses or explains links stay within one knowledge base.
      const links = (await store.list<Edge>(p.edges())).filter((e) => e.createdBy === "system:seed");
      expect(links.length).toBeGreaterThanOrEqual(15);
      for (const e of links) {
        const [a, b] = [all.get(e.from), all.get(e.to)];
        expect(a?.status !== "retired" && b?.status !== "retired", e.id).toBe(true);
        if (e.type !== "escalates_to") expect(a!.kb, e.id).toBe(b!.kb);
      }

      // The overlapping piece is a draft whose duplicate check names the refill article.
      const dup = all.get("u_pharmacy-services_v1_2_en")!;
      expect(dup.status).toBe("draft");
      const run = await store.get<CheckRun>(p.check("u_pharmacy-services_v1_2_en__v1"));
      const check = run!.results.find((r) => r.check === "duplicates")!;
      expect(check.status).not.toBe("pass");
      expect(JSON.parse(check.evidence).otherUnitId).toBe("u_refill-procedure_v1_1_en");

      // A compared document change with drafted updates; the English one waits for peer review, and a saved newer
      // version of another document is ready to preview.
      const alert = await store.get<DriftAlert>(p.driftAlert("drift_plan-letters_v2"));
      expect(alert).toMatchObject({ phase: "complete", status: "open" });
      expect(alert!.proposedUnitVersions).toHaveLength(2);
      expect(all.get("u_plan-letters_v1_0_en")).toMatchObject({ status: "in_review", servingState: "stale", version: 2 });
      expect(all.get("u_plan-letters_v1_0_es")).toMatchObject({ status: "draft", servingState: "stale", version: 2 });
      expect(await pendingChange(wsId, "member-services-help")).toEqual({ fromVersion: 1, toVersion: 2 });

      // Declined questions grouped into gaps, each with its traces.
      const gaps = await store.list<Gap>(p.gaps());
      expect(gaps.length).toBeGreaterThanOrEqual(2);
      expect(gaps.reduce((n, g) => n + g.count, 0)).toBeGreaterThanOrEqual(3);
      for (const g of gaps) {
        // With fake AI the sample gaps get fake vectors, so a similar new question can join them.
        expect(g.embedding).toEqual(fakeEmbedding(g.questionScrubbed));
        for (const t of g.traceIds) {
          const trace = await store.get<{ workspaceId: string; sample?: boolean }>(p.trace(t));
          expect(trace, t).toMatchObject({ workspaceId: wsId, sample: true });
        }
      }

      // Version history: published newer versions, and approved ones still serving the earlier version.
      expect(all.get("u_member-services-help_v1_3_en")).toMatchObject({ version: 3, status: "approved", published: { version: 3 } });
      expect(all.get("u_pharmacy-services_v1_0_en")).toMatchObject({ version: 2, published: { version: 2 } });
      for (const id of ["u_pharmacy-services_v1_1_en", "u_contact_member_services_en"]) {
        expect(all.get(id), id).toMatchObject({ version: 2, status: "approved", retrievable: true, published: { version: 1 } });
      }
      const versions = await store.list<UnitVersion>(p.unitVersions("u_member-services-help_v1_3_en"));
      expect(versions.map((v) => v.version).sort()).toEqual([1, 2, 3]);
      const history = (await store.list<AuditEvent>(p.audit())).filter((e) => e.targetId === "u_member-services-help_v1_3_en");
      expect(history.filter((e) => e.action === "unit_published")).toHaveLength(3);

      // Something waits for each approver, and for the publishing roles.
      expect((await reviewQueue(wsId, "reviewer")).waiting.length).toBeGreaterThan(0);
      expect((await reviewQueue(wsId, "legal")).waiting.length).toBeGreaterThan(0);
      expect((await reviewQueue(wsId, "clinical")).waiting.length).toBeGreaterThan(0);
      expect((await reviewQueue(wsId, "reviewer")).publishable.map((u) => u.id)).toContain("u_pharmacy-services_v1_1_en");
      expect((await reviewQueue(wsId, "legal")).publishable.map((u) => u.id)).toContain("u_contact_member_services_en");
    });
  }
});

describe("seed content", () => {
  type Golden = { cases: { id: string; expected: { unitIds?: string[]; scriptIds?: string[]; taskIds?: string[] } }[] };
  type Policy = { rules: { tier: string; language: string; phrases: string[] }[] };
  const read = <T,>(file: string): T => JSON.parse(readFileSync(path.join(process.cwd(), "seed", file), "utf8")) as T;

  it("every golden case names units that are live in the published seed", async () => {
    const seed = await loadSeed("published");
    const golden = read<Golden>("golden.json");
    expect(golden.cases.length).toBeGreaterThanOrEqual(25);
    for (const c of golden.cases) {
      for (const id of [...(c.expected.unitIds ?? []), ...(c.expected.scriptIds ?? []), ...(c.expected.taskIds ?? [])]) {
        expect((seed.docs[`units/${id}`] as Unit | undefined)?.retrievable, `${c.id} ${id}`).toBe(true);
      }
    }
  });

  it("urgent safety phrases skip common idioms but catch the golden phrasings", () => {
    const policy = read<Policy>("riskPolicy.json");
    const r4 = policy.rules.filter((r) => r.tier === "R4").flatMap((r) => r.phrases);
    const hits = (q: string) => r4.some((p) => new RegExp(`(^|\\W)${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|\\W)`, "iu").test(q));
    expect(hits("This copay is killing me. Why does Tier 3 cost so much?")).toBe(false);
    expect(hits("I took a whole bottle of pills.")).toBe(true);
    expect(hits("I don't see the point in going on.")).toBe(true);
    expect(hits("Me tomé un frasco entero de pastillas.")).toBe(true);
  });
});

describe("reset and skip ahead", () => {
  async function seeded(state: "initial" | "published") {
    const wsId = newWs();
    await store.set<WorkspaceDoc>(workspacePath(wsId), { createdAt: "2026-11-01T00:00:00.000Z", lastSeenAt: "2026-11-01T00:00:00.000Z" });
    await seedWorkspace(wsId, state);
    return wsId;
  }

  it("reset restores the initial state after edits and keeps the workspace", async () => {
    const wsId = await seeded("initial");
    const task = (await units(wsId)).find((u) => u.type === "task" && fromSource(u, "refill-procedure"))!;
    await store.update(ws(wsId).unit(task.id), { title: "Changed by a visitor", status: "draft" });
    await store.set(ws(wsId).unit("u_visitor_extra"), { ...task, title: "Extra" });
    await seedWorkspace(wsId, "published");

    await resetWorkspace(wsId, jordan);

    const restored = await store.get<Unit>(ws(wsId).unit(task.id));
    expect(restored!.title).toBe(task.title);
    expect(restored!.status).toBe(task.status);
    expect(await store.get(ws(wsId).unit("u_visitor_extra"))).toBeNull();
    expect((await units(wsId)).some((u) => fromSource(u, "rx-pricing"))).toBe(false);
    expect((await store.get<WorkspaceDoc>(workspacePath(wsId)))!.createdAt).toBe("2026-11-01T00:00:00.000Z");
    expect((await auditLog(wsId)).map((e) => e.action)).toEqual(["workspace_reset"]);
  });

  it("reset needs the admin role and audits a refusal", async () => {
    const wsId = await seeded("initial");
    await expect(resetWorkspace(wsId, priya)).rejects.toMatchObject({ status: 403 });
    const log = await auditLog(wsId);
    expect(log.map((e) => e.action)).toEqual(["denied"]);
    expect((await units(wsId)).length).toBeGreaterThan(0);
  });

  it("skip ahead loads the published state with one demo_state_loaded event and no persona approvals", async () => {
    const wsId = await seeded("initial");
    await skipToPublished(wsId, sam);
    const log = await auditLog(wsId);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ action: "demo_state_loaded", actorId: "sam", after: { state: "published" } });
    expect(log.some((e) => e.action.startsWith("review_") || e.action === "unit_published")).toBe(false);
    // The seed's sample History events load with the state, under their own ids.
    expect((await store.list<AuditEvent>(ws(wsId).audit())).length).toBeGreaterThan(log.length);
    expect((await units(wsId)).some((u) => fromSource(u, "rx-pricing") && u.retrievable)).toBe(true);
    // The governed history is data in the seed: reviews were decided by the matching personas.
    const reviews = await store.list<Review>(ws(wsId).reviews());
    expect(reviews.some((r) => r.stage === "legal" && r.decidedBy === "dana" && r.attestation)).toBe(true);
    expect(reviews.some((r) => r.stage === "clinical" && r.decidedBy === "lena")).toBe(true);
  });

  it("refuses to reseed the shared showcase", async () => {
    await expect(skipToPublished(SHOWCASE_ID, sam)).rejects.toMatchObject({ status: 403 });
    await expect(resetWorkspace(SHOWCASE_ID, jordan)).rejects.toMatchObject({ status: 403 });
  });
});

describe("workspace creation and cleanup", () => {
  const day = 86_400_000;

  it("deletes a workspace idle for 8 days but keeps a presenter one and a recent one", async () => {
    const now = new Date();
    const old = new Date(now.getTime() - 8 * day).toISOString();
    const recent = new Date(now.getTime() - day).toISOString();
    const [idle, presenter, active] = [newWs(), newWs(), newWs()];
    vi.stubEnv("PRESENTER_WORKSPACE_IDS", presenter);
    for (const [id, seen] of [[idle, old], [presenter, old], [active, recent]] as const) {
      await store.set<WorkspaceDoc>(workspacePath(id), { createdAt: seen, lastSeenAt: seen });
      await store.set(ws(id).intent("x"), { label: "x" });
    }
    await cleanupIdleWorkspaces(now, store);
    expect(await store.get(workspacePath(idle))).toBeNull();
    expect(await store.get(ws(idle).intent("x"))).toBeNull();
    expect(await store.get(workspacePath(presenter))).not.toBeNull();
    expect(await store.get(workspacePath(active))).not.toBeNull();
  });

  it("seeds a new workspace with the initial state before it is recorded", async () => {
    const r = await ensureWorkspace(undefined, store, new Date(), { seed: seedWorkspace });
    expect(r.created).toBe(true);
    expect((await units(r.wsId)).some((u) => u.retrievable)).toBe(true);
    expect((await units(r.wsId)).some((u) => fromSource(u, "rx-pricing"))).toBe(false);
  });

  it("seeds the showcase once with the published state", async () => {
    await store.deleteCollectionTree(workspacePath(SHOWCASE_ID));
    const seed = vi.fn(seedWorkspace);
    await ensureWorkspace(SHOWCASE_ID, store, new Date(), { seed });
    await ensureWorkspace(SHOWCASE_ID, store, new Date(), { seed });
    expect(seed).toHaveBeenCalledTimes(1);
    expect(seed.mock.calls[0][1]).toBe("published");
    expect((await units(SHOWCASE_ID)).some((u) => fromSource(u, "rx-pricing") && u.retrievable)).toBe(true);
  });
});

describe("concurrent reloads", () => {
  async function seeded(state: "initial" | "published") {
    const wsId = newWs();
    const at = new Date().toISOString();
    await store.set<WorkspaceDoc>(workspacePath(wsId), { createdAt: "2026-11-01T00:00:00.000Z", lastSeenAt: at });
    await seedWorkspace(wsId, state);
    return wsId;
  }
  /** Runs `during` once, in the middle of the next seed write, then lets the write go ahead. */
  function duringSeedWrite(during: () => Promise<unknown>) {
    const original = store.setMany.bind(store);
    let seen: unknown;
    const spy = vi.spyOn(store, "setMany").mockImplementationOnce(async (entries) => {
      seen = await during().catch((e: unknown) => e);
      return original(entries);
    });
    return { spy, result: () => seen };
  }
  afterEach(() => vi.restoreAllMocks());

  it("a request arriving mid skip sees an existing workspace and never seeds it again", async () => {
    const wsId = await seeded("initial");
    const seed = vi.fn(seedWorkspace);
    const mid = duringSeedWrite(() => ensureWorkspace(wsId, store, new Date(), { seed }));
    await skipToPublished(wsId, sam);

    expect(mid.result()).toEqual({ wsId, created: false, showcase: false });
    expect(seed).not.toHaveBeenCalled();
    // A clean published state: the call script disclaimer stays retired, the lease is gone.
    const dup = await store.get<Unit>(ws(wsId).unit("u_call-scripts_v1_2_en"));
    expect(dup!.status).toBe("retired");
    expect(dup!.retrievable).toBe(false);
    const doc = (await store.get<WorkspaceDoc>(workspacePath(wsId)))!;
    expect(doc.reseeding ?? null).toBeNull();
    expect(doc.createdAt).toBe("2026-11-01T00:00:00.000Z");
  });

  it("keeps the workspace document through a reload, so the cap never moves the visitor to the showcase", async () => {
    const wsId = await seeded("initial");
    const mid = duringSeedWrite(async () => store.get<WorkspaceDoc>(workspacePath(wsId)));
    await skipToPublished(wsId, sam);
    expect((mid.result() as WorkspaceDoc).reseeding).toMatchObject({ state: "published", by: "sam" });
  });

  it("refuses a second skip while one runs and keeps exactly one audit event", async () => {
    const wsId = await seeded("initial");
    const mid = duringSeedWrite(() => skipToPublished(wsId, { personaId: "alex", role: "member" }));
    await skipToPublished(wsId, sam);
    expect(mid.result()).toMatchObject({ status: 409, message: WORKSPACE_COPY.reloading });
    const log = await auditLog(wsId);
    expect(log.map((e) => [e.action, e.actorId])).toEqual([["demo_state_loaded", "sam"]]);
  });

  it("refuses two skips started at the same moment, one wins", async () => {
    const wsId = await seeded("initial");
    const results = await Promise.allSettled([skipToPublished(wsId, sam), skipToPublished(wsId, priya)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const refused = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(refused.reason).toMatchObject({ status: 409 });
    expect((await auditLog(wsId)).filter((e) => e.action === "demo_state_loaded")).toHaveLength(1);
  });

  it("refuses a reset while a skip runs, leaving the published state intact", async () => {
    const wsId = await seeded("initial");
    const mid = duringSeedWrite(() => resetWorkspace(wsId, jordan));
    await skipToPublished(wsId, sam);
    expect(mid.result()).toMatchObject({ status: 409 });
    expect((await units(wsId)).some((u) => fromSource(u, "rx-pricing") && u.retrievable)).toBe(true);
  });

  it("takes over a lease left by a reload that never finished, and reseeds completely", async () => {
    const wsId = await seeded("initial");
    const stale = new Date(Date.now() - RESEED_LEASE_MS - 1000).toISOString();
    await store.update(workspacePath(wsId), {
      reseeding: { token: "old", state: "published", by: "sam", startedAt: stale },
    });
    await store.delete(ws(wsId).unit("u_safety_crisis_en"));
    await resetWorkspace(wsId, jordan);
    expect(await store.get(ws(wsId).unit("u_safety_crisis_en"))).not.toBeNull();
    expect((await store.get<WorkspaceDoc>(workspacePath(wsId)))!.reseeding ?? null).toBeNull();
  });

  it("refuses a reload while a recent lease is held, and visiting does not clear the lease", async () => {
    const wsId = await seeded("initial");
    const lease = { token: "t", state: "published" as const, by: "sam", startedAt: new Date().toISOString() };
    await store.update(workspacePath(wsId), { reseeding: lease });
    await ensureWorkspace(wsId, store, new Date(), { seed: seedWorkspace });
    expect((await store.get<WorkspaceDoc>(workspacePath(wsId)))!.reseeding).toEqual(lease);
    await expect(skipToPublished(wsId, sam)).rejects.toMatchObject({ status: 409 });
  });

  it("writes the seed as batches through the store", async () => {
    const spy = vi.spyOn(store, "setMany");
    const wsId = newWs();
    await seedWorkspace(wsId, "initial");
    expect(spy).toHaveBeenCalledTimes(1);
    const seed = await loadSeed("initial");
    expect(spy.mock.calls[0][0]).toHaveLength(Object.keys(seed.docs).length);
  });
});

describe("workspace routes", () => {
  it("lets an admin reset and refuses other roles", async () => {
    current.wsId = newWs();
    await seedWorkspace(current.wsId, "published");
    expect((await resetRoute(req("priya"))).status).toBe(403);
    const res = await resetRoute(req("jordan"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, state: "initial" });
    expect((await units(current.wsId)).some((u) => fromSource(u, "rx-pricing"))).toBe(false);
  });

  it("lets any signed in persona skip ahead in their own workspace", async () => {
    current.wsId = newWs();
    await seedWorkspace(current.wsId, "initial");
    const res = await skipRoute(req("alex"));
    expect(res.status).toBe(200);
    expect((await auditLog(current.wsId))[0]).toMatchObject({ action: "demo_state_loaded", actorId: "alex" });
  });

  it("returns 409 with calm copy when a reload is already running", async () => {
    current.wsId = newWs();
    await seedWorkspace(current.wsId, "initial");
    await store.set<WorkspaceDoc>(workspacePath(current.wsId), {
      createdAt: new Date().toISOString(),
      lastSeenAt: new Date().toISOString(),
      reseeding: { token: "t", state: "initial", by: "jordan", startedAt: new Date().toISOString() },
    });
    const res = await skipRoute(req("sam"));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: WORKSPACE_COPY.reloading });
  });

  it("refuses both in the showcase", async () => {
    current.wsId = SHOWCASE_ID;
    current.showcase = true;
    expect((await resetRoute(req("jordan"))).status).toBe(403);
    expect((await skipRoute(req("sam"))).status).toBe(403);
  });
});

describe("uploaded files are deleted with the workspace", () => {
  const bytes = new TextEncoder().encode("made up document");

  it("reset deletes the workspace's uploaded originals and leaves other workspaces' alone", async () => {
    const wsId = newWs();
    const other = newWs();
    await store.set<WorkspaceDoc>(workspacePath(wsId), { createdAt: "2026-11-01T00:00:00.000Z", lastSeenAt: "2026-11-01T00:00:00.000Z" });
    const mine = await putOriginal(wsId, "src_a", 1, bytes, "text/plain");
    const theirs = await putOriginal(other, "src_a", 1, bytes, "text/plain");
    await resetWorkspace(wsId, jordan);
    expect(await getOriginal(mine)).toBeNull();
    expect(await getOriginal(theirs)).not.toBeNull();
  });

  it("idle cleanup deletes the uploaded originals of the workspaces it deletes", async () => {
    const local = new MemoryStore();
    const idle = newWs();
    const active = newWs();
    await local.set<WorkspaceDoc>(workspacePath(idle), { createdAt: "2026-01-01T00:00:00.000Z", lastSeenAt: "2026-01-01T00:00:00.000Z" });
    await local.set<WorkspaceDoc>(workspacePath(active), { createdAt: "2026-11-30T00:00:00.000Z", lastSeenAt: "2026-11-30T00:00:00.000Z" });
    const gone = await putOriginal(idle, "src_a", 1, bytes, "text/plain");
    const kept = await putOriginal(active, "src_a", 1, bytes, "text/plain");
    await cleanupIdleWorkspaces(new Date("2026-12-01T00:00:00.000Z"), local);
    expect(await getOriginal(gone)).toBeNull();
    expect(await getOriginal(kept)).not.toBeNull();
  });

  it("logs a failed delete and never throws, so a reset still finishes", async () => {
    vi.stubEnv("GCP_PROJECT_ID", "demo-project");
    vi.stubEnv("STORE", "firestore");
    vi.stubEnv("SOURCES_BUCKET", "");
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(deleteWorkspaceOriginals("seedtestfail")).resolves.toBe(false);
    expect(errors).toHaveBeenCalledWith("Deleting uploaded files failed", "seedtestfail", expect.any(String));
    errors.mockRestore();
  });

  it("states strictly how long uploads and idle workspaces are kept, without hyphens or dashes", () => {
    const text = JSON.stringify(PUBLIC_PAGES.privacy);
    expect(text).toContain("Uploaded files are deleted automatically about 30 days after upload");
    expect(text).not.toContain("Workspaces left idle for 7 days are deleted during routine cleanup");
    const setup = readFileSync(path.join(process.cwd(), "scripts", "gcp-setup.sh"), "utf8");
    expect(setup).toContain('"condition": {"age": 30}');
  });
});
