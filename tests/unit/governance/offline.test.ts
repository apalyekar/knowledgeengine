import { NextRequest } from "next/server";
import { fakeAi, type GenerateRequest } from "@/lib/ai/fakeAi";
import { answer } from "@/lib/answer/answer";
import { SESSION_COOKIE, signSession } from "@/lib/auth/session";
import { CRISIS_FALLBACK } from "@/lib/copy/answer";
import { INGEST_COPY } from "@/lib/copy/ingest";
import { OFFLINE_COPY } from "@/lib/copy/offline";
import { ws } from "@/lib/db/paths";
import type { Trace, Unit } from "@/lib/domain/schemas";
import type { Actor } from "@/lib/governance/common";
import { bringOnline, canChangeOnline, takeOffline } from "@/lib/governance/offline";
import { DEFAULT_CHANNELS } from "@/lib/prompts/channel";
import { RISK_PROMPT_VERSION } from "@/lib/prompts/risk";
import { loadSnapshot } from "@/lib/retrieval/cache";
import { offlineControlProps } from "@/lib/studio/offlineView";
import { seedWorkspace } from "@/lib/workspace/seed";
import { ACTORS, auditLog, getUnit, httpError, setup, store, unit } from "./helpers";

const current = vi.hoisted(() => ({ wsId: "", showcase: false }));
vi.mock("@/lib/workspace/current", () => ({
  getCurrentWorkspace: async () => ({ wsId: current.wsId, created: false, showcase: current.showcase }),
}));

import { POST as offlineRoute } from "@/app/api/internal/units/[id]/offline/route";

const JORDAN: Actor = { personaId: "jordan", role: "admin" };
const REASON = "Wording is under legal review this week.";
const published = (over: Partial<NonNullable<Unit["published"]>> = {}) => ({
  version: 1,
  title: "Prescription copays",
  summary: "How copays work.",
  body: { type: "article" as const, sections: [{ heading: "Copays", text: "Tier 1 costs $10." }] },
  searchText: "copays",
  embedding: new Array<number>(768).fill(0),
  publishedAt: "2026-01-01T00:00:00.000Z",
  publishedBy: "marcus",
  ...over,
});
const live = (over: Partial<Unit> = {}) =>
  unit({ status: "approved", published: published({ title: over.title ?? "Prescription copays", summary: over.summary ?? "How copays work.", ...(over.body ? { body: over.body } : {}) }), retrievable: true, servingState: "live", title: "Prescription copays", summary: "How copays work.", ...over });

describe("who may take a piece offline (final approval stage, or Admin)", () => {
  const roles = ["author", "reviewer", "legal", "clinical", "advocate", "member", "admin"] as const;
  const allowed = (shape: Pick<Unit, "type" | "regulatedClass">) => roles.filter((r) => canChangeOnline(r, shape));
  it("follows each approval path", () => {
    expect(allowed({ type: "article", regulatedClass: "none" })).toEqual(["reviewer", "admin"]);
    expect(allowed({ type: "task", regulatedClass: "clinical" })).toEqual(["clinical", "admin"]);
    expect(allowed({ type: "article", regulatedClass: "legal" })).toEqual(["legal", "admin"]);
    expect(allowed({ type: "script", regulatedClass: "none" })).toEqual(["legal", "admin"]);
    // A clinical script's path ends with Legal.
    expect(allowed({ type: "script", regulatedClass: "clinical" })).toEqual(["legal", "admin"]);
  });

  it("is enforced on the server with an audited 403", async () => {
    const wsId = await setup({ a1: live() });
    for (const actor of [ACTORS.priya, ACTORS.dana, ACTORS.lena, ACTORS.sam]) {
      expect((await httpError(takeOffline(wsId, actor, "a1", REASON))).status).toBe(403);
    }
    expect((await auditLog(wsId)).filter((e) => e.action === "denied").length).toBe(4);
    expect((await getUnit(wsId, "a1")).retrievable).toBe(true);
  });
});

describe("taking a piece offline", () => {
  it("needs a reason of at least 10 characters", async () => {
    const wsId = await setup({ a1: live() });
    const e = await httpError(takeOffline(wsId, ACTORS.marcus, "a1", "  too short "));
    expect(e).toMatchObject({ status: 400, message: OFFLINE_COPY.reasonTooShort(10) });
  });

  it("stops answers using it and its variant at once, keeps its status and history, and audits the reason", async () => {
    const wsId = await setup({
      a1: live({ variantGroupId: "g_pair" }),
      a1_es: live({ variantGroupId: "g_pair", language: "es", translationOf: "a1" }),
    });
    expect((await loadSnapshot(wsId)).units.map((u) => u.id).sort()).toEqual(["a1", "a1_es"]);
    const r = await takeOffline(wsId, ACTORS.marcus, "a1", REASON);
    expect(r).toEqual({ changed: ["a1", "a1_es"], unchanged: [], already: false });
    for (const id of ["a1", "a1_es"]) {
      const u = await getUnit(wsId, id);
      expect(u).toMatchObject({ status: "approved", retrievable: false, servingState: "live", offline: { by: "marcus", reason: REASON, publishedVersion: 1 } });
      expect(u.published?.version).toBe(1);
    }
    const snap = await loadSnapshot(wsId);
    expect(snap.units).toHaveLength(0);
    expect(snap.offline?.map((u) => u.id).sort()).toEqual(["a1", "a1_es"]);
    const event = (await auditLog(wsId)).find((e) => e.action === "unit_taken_offline");
    expect(event).toMatchObject({ actorId: "marcus", targetId: "a1", after: { reason: REASON, units: ["a1", "a1_es"] } });

    // Running it again changes nothing.
    expect(await takeOffline(wsId, JORDAN, "a1", REASON)).toEqual({ changed: [], unchanged: [], already: true });
  });

  it("refuses a piece with nothing published, and a retired piece", async () => {
    const wsId = await setup({ d1: unit(), r1: live({ status: "retired" }) });
    expect((await httpError(takeOffline(wsId, ACTORS.marcus, "d1", REASON))).status).toBe(409);
    expect((await httpError(takeOffline(wsId, ACTORS.marcus, "r1", REASON))).status).toBe(409);
  });
});

describe("bringing a piece back online", () => {
  it("returns an unchanged piece to serving and keeps a drift Stale flag", async () => {
    const wsId = await setup({ a1: live({ servingState: "stale" }) });
    await takeOffline(wsId, ACTORS.marcus, "a1", REASON);
    const r = await bringOnline(wsId, JORDAN, "a1");
    expect(r).toEqual({ changed: ["a1"], unchanged: [], already: false });
    expect(await getUnit(wsId, "a1")).toMatchObject({ retrievable: true, servingState: "stale", offline: null });
    expect((await auditLog(wsId)).some((e) => e.action === "unit_back_online" && e.actorId === "jordan")).toBe(true);
    expect(await bringOnline(wsId, JORDAN, "a1")).toEqual({ changed: [], unchanged: [], already: true });
  });

  it("refuses a piece with a newer working version: it must be approved and published through review", async () => {
    const wsId = await setup({ a1: live() });
    await takeOffline(wsId, ACTORS.marcus, "a1", REASON);
    await store.update(ws(wsId).unit("a1"), { version: 2, status: "draft" });
    const e = await httpError(bringOnline(wsId, ACTORS.marcus, "a1"));
    expect(e).toMatchObject({ status: 409, message: OFFLINE_COPY.changed });
    expect((await getUnit(wsId, "a1")).retrievable).toBe(false);
  });

  it("keeps a changed variant offline while the unchanged piece comes back", async () => {
    const wsId = await setup({
      a1: live({ variantGroupId: "g_pair2" }),
      a1_es: live({ variantGroupId: "g_pair2", language: "es" }),
    });
    await takeOffline(wsId, ACTORS.marcus, "a1", REASON);
    await store.update(ws(wsId).unit("a1_es"), { version: 2, status: "draft" });
    expect(await bringOnline(wsId, ACTORS.marcus, "a1")).toEqual({ changed: ["a1"], unchanged: ["a1_es"], already: false });
    expect((await getUnit(wsId, "a1_es")).offline).toBeTruthy();
  });
});

describe("answers while a piece is offline", () => {
  const TIERS = "u_rx-pricing_v1_1_en";
  const DISCLAIMER = "u_rx-pricing_v1_0_en";
  const PRICING = "How much will my prescription cost?";
  const isAnswerCall = (r: GenerateRequest) => r.system.includes("Prompt core.v1");
  const offered = (r: GenerateRequest) => [...r.user.matchAll(/ref="([^"@]+)@(\d+)"/g)].map((m) => ({ unitId: m[1], version: Number(m[2]) }));
  let n = 0;

  async function fresh() {
    process.env.STORE = "memory";
    process.env.AI = "fake";
    fakeAi.reset();
    const wsId = `w-offline-${++n}-${Date.now()}`;
    await seedWorkspace(wsId, "published");
    await store.set(ws(wsId).thresholds(), { retrievalMin: 0.15 });
    fakeAi.respond(`Prompt ${RISK_PROMPT_VERSION}`, () => ({ tier: "R1", category: "none", confidence: 0.95, alternativeTier: "none", alternativeCategory: "none", expedited: false, rationale: "t" }));
    fakeAi.respond(isAnswerCall, (req) => {
      const ref = offered(req).find((u) => u.unitId === TIERS);
      return {
        abstain: !ref,
        abstainReason: ref ? "none" : "no_match",
        answer: ref ? "Tier 2 covers generic drugs with a 10 dollar copay." : "",
        citations: ref ? [{ ...ref, quote: "Tier 2 covers generic drugs with a 10 dollar copay." }] : [],
        scriptIds: [],
        taskId: "",
      };
    });
    return wsId;
  }
  const ask = (wsId: string, question: string, channel: "advocate" | "member" = "member") =>
    answer({ question, channel }, { wsId, personaId: "alex", channelConfig: DEFAULT_CHANNELS[channel] });

  it("withholds a pricing answer when its required disclaimer is offline, and serves it again once back", async () => {
    const wsId = await fresh();
    expect((await ask(wsId, PRICING)).scripts.map((s) => s.unitId)).toContain(DISCLAIMER);
    await takeOffline(wsId, ACTORS.dana, DISCLAIMER, REASON);
    const r = await ask(wsId, PRICING);
    expect(r).toMatchObject({ abstained: true, abstainReason: "insufficient_support" });
    const trace = (await store.get<Trace>(ws(wsId).trace(r.traceId)))!;
    expect(trace.steps.some((s) => s.detail.includes("is offline"))).toBe(true);
    await bringOnline(wsId, ACTORS.dana, DISCLAIMER);
    expect((await ask(wsId, PRICING)).abstained).toBe(false);
  });

  it("answers from another piece or declines when the cited piece is offline", async () => {
    const wsId = await fresh();
    await takeOffline(wsId, ACTORS.marcus, TIERS, REASON);
    const r = await ask(wsId, PRICING);
    expect(r.citations.map((c) => c.unitId)).not.toContain(TIERS);
  });

  it("serves the built in crisis message with 911 and 988 when the safety script is offline", async () => {
    const wsId = await fresh();
    await takeOffline(wsId, ACTORS.dana, "u_safety_crisis_en", REASON);
    const r = await ask(wsId, "I don't see the point in going on");
    expect(r.risk?.tier).toBe("R4");
    expect(r.scripts).toHaveLength(0);
    expect(r.answer).toBe(CRISIS_FALLBACK.en.join(" "));
    expect(r.answer).toContain("911");
    expect(r.answer).toContain("988");
  });
});

describe("publishing while offline", () => {
  it("brings a newly approved and published version back online", async () => {
    const wsId = await fresh2();
    const id = "u_rx-pricing_v1_3_en";
    await takeOffline(wsId, JORDAN, id, REASON);
    const { editUnit, submitUnit, publishUnit } = await import("@/lib/governance/workflow");
    const { decide, requiredStages } = await import("@/lib/governance/reviews");
    await editUnit(wsId, id, ACTORS.priya, { summary: "Generic drugs may be substituted when the prescriber allows it." });
    await expect(bringOnline(wsId, JORDAN, id)).rejects.toMatchObject({ status: 409 });
    await submitUnit(wsId, id, ACTORS.priya);
    const approver = { peer: ACTORS.marcus, legal: ACTORS.dana, clinical: ACTORS.lena } as const;
    const stages = requiredStages(await getUnit(wsId, id));
    for (const stage of stages) {
      await decide(wsId, id, approver[stage], { decision: "approved", comment: "Fine.", ...(stage === "legal" ? { attestation: true } : {}) });
    }
    const u = await publishUnit(wsId, id, approver[stages[stages.length - 1]]);
    expect(u).toMatchObject({ retrievable: true, offline: null });
    expect(u.published?.version).toBe(2);
  });

  async function fresh2() {
    process.env.STORE = "memory";
    process.env.AI = "fake";
    fakeAi.reset();
    const wsId = `w-offline-pub-${Date.now()}`;
    await seedWorkspace(wsId, "published");
    return wsId;
  }
});

describe("take offline route", () => {
  const SECRET = "offline route secret";
  const req = (personaId: string, reason: string) =>
    new NextRequest("http://localhost/api/internal/units/a1/offline", {
      method: "POST",
      headers: { cookie: `${SESSION_COOKIE}=${signSession(personaId, SECRET)}`, host: "localhost", "content-type": "application/json" },
      body: JSON.stringify({ reason }),
    });
  const ctx = { params: Promise.resolve({ id: "a1" }) };
  beforeEach(() => {
    vi.stubEnv("SESSION_SECRET", SECRET);
    current.showcase = false;
  });
  afterEach(() => vi.unstubAllEnvs());

  it("takes the piece offline for the Reviewer and refuses the shared showcase", async () => {
    current.wsId = await setup({ a1: live() });
    current.showcase = true;
    const refused = await offlineRoute(req("marcus", REASON), ctx);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: INGEST_COPY.showcase });
    current.showcase = false;
    const res = await offlineRoute(req("marcus", REASON), ctx);
    expect(res.status).toBe(200);
    expect((await getUnit(current.wsId, "a1")).retrievable).toBe(false);
  });
});

describe("offline review fix round", () => {
  const TIERS = "u_rx-pricing_v1_1_en";
  const DISCLAIMER = "u_rx-pricing_v1_0_en";
  const PRICING = "How much will my prescription cost?";
  const isAnswerCall = (r: GenerateRequest) => r.system.includes("Prompt core.v1");
  const offered = (r: GenerateRequest) => [...r.user.matchAll(/ref="([^"@]+)@(\d+)"/g)].map((m) => ({ unitId: m[1], version: Number(m[2]) }));
  let k = 0;
  async function fresh(tier: "R1" | "R2" = "R1") {
    process.env.STORE = "memory";
    process.env.AI = "fake";
    fakeAi.reset();
    const wsId = `w-offline-r2-${++k}-${Date.now()}`;
    await seedWorkspace(wsId, "published");
    await store.set(ws(wsId).thresholds(), { retrievalMin: 0.15 });
    fakeAi.respond(`Prompt ${RISK_PROMPT_VERSION}`, () => ({
      tier,
      category: tier === "R2" ? "member_specific" : "none",
      confidence: 0.95,
      alternativeTier: "none",
      alternativeCategory: "none",
      expedited: false,
      rationale: "t",
    }));
    fakeAi.respond(isAnswerCall, (req) => {
      const ref = offered(req).find((u) => u.unitId === TIERS);
      return {
        abstain: !ref,
        abstainReason: ref ? "none" : "no_match",
        answer: ref ? "Tier 2 covers generic drugs with a 10 dollar copay." : "",
        citations: ref ? [{ ...ref, quote: "Tier 2 covers generic drugs with a 10 dollar copay." }] : [],
        scriptIds: [],
        taskId: "",
      };
    });
    return wsId;
  }
  const ask = (wsId: string) => answer({ question: PRICING, channel: "member" }, { wsId, personaId: "alex", channelConfig: DEFAULT_CHANNELS.member });

  it("still withholds the answer after the offline disclaimer is edited", async () => {
    const wsId = await fresh();
    await takeOffline(wsId, ACTORS.dana, DISCLAIMER, REASON);
    const { editUnit } = await import("@/lib/governance/workflow");
    await editUnit(wsId, DISCLAIMER, ACTORS.priya, { summary: "Fixing the wording." });
    expect((await getUnit(wsId, DISCLAIMER)).status).toBe("draft");
    const { invalidateRetrievalCache } = await import("@/lib/retrieval/cache");
    invalidateRetrievalCache(wsId);
    expect(await ask(wsId)).toMatchObject({ abstained: true, abstainReason: "insufficient_support" });
  });

  it("still withholds the answer after a drift proposal on the offline disclaimer", async () => {
    const wsId = await fresh();
    await takeOffline(wsId, ACTORS.dana, DISCLAIMER, REASON);
    const u = await getUnit(wsId, DISCLAIMER);
    await store.update(ws(wsId).unit(DISCLAIMER), { status: "draft", version: u.version + 1, origin: "ai_proposed_update", servingState: "stale" });
    const { invalidateRetrievalCache } = await import("@/lib/retrieval/cache");
    invalidateRetrievalCache(wsId);
    expect((await ask(wsId)).abstained).toBe(true);
  });

  it("withholds an R2 price answer while its disclaimer is offline", async () => {
    const wsId = await fresh("R2");
    await takeOffline(wsId, ACTORS.dana, DISCLAIMER, REASON);
    const r = await ask(wsId);
    expect(r.abstained).toBe(true);
    expect(r.scripts.map((s) => s.unitId)).not.toContain(DISCLAIMER);
  });

  it("refuses a reason over 500 characters", async () => {
    const wsId = await setup({ a1: live() });
    expect(await httpError(takeOffline(wsId, ACTORS.marcus, "a1", "x".repeat(501)))).toMatchObject({ status: 400, message: OFFLINE_COPY.reasonTooLong(500) });
  });

  it("answers plainly that a retired piece is retired when asked to bring it back", async () => {
    const wsId = await setup({ a1: live() });
    await takeOffline(wsId, ACTORS.marcus, "a1", REASON);
    await store.update(ws(wsId).unit("a1"), { status: "retired" });
    expect(await httpError(bringOnline(wsId, ACTORS.marcus, "a1"))).toMatchObject({ status: 409, message: OFFLINE_COPY.retired });
  });

  it("brings back the offline variant when the published piece is already online", async () => {
    const wsId = await setup({
      p_en: live({ variantGroupId: "g_pub" }),
      p_es: live({ variantGroupId: "g_pub", language: "es" }),
    });
    await takeOffline(wsId, ACTORS.marcus, "p_en", REASON);
    // A newly published English version brought English back; Spanish is still offline.
    await store.update(ws(wsId).unit("p_en"), { offline: null, retrievable: true });
    const en = { ...(await getUnit(wsId, "p_en")), id: "p_en" };
    const es = { ...(await getUnit(wsId, "p_es")), id: "p_es" };
    expect(offlineControlProps("reviewer", en, [es], false)?.variantOffline).toBe("Spanish");
    expect(await bringOnline(wsId, ACTORS.marcus, "p_en")).toEqual({ changed: ["p_es"], unchanged: [], already: false });
    expect((await getUnit(wsId, "p_es")).retrievable).toBe(true);
  });

  it("shows the crisis warning only for the governed safety script and its variant", () => {
    const body = { type: "script" as const, usage: "opening" as const, lines: [{ id: "l1", text: "x", verbatim: true as const, label: "Verbatim (Legal)" as const }], approvedTextHash: "h" };
    const script = (id: string, group: string) => ({ ...live({ type: "script", regulatedClass: "clinical", variantGroupId: group, body }), id });
    const safety = script("safe_en", "g_safe");
    const safetyEs = script("safe_es", "g_safe");
    const other = script("other_en", "g_other");
    expect(offlineControlProps("legal", safety, [safetyEs], false, "safe_en")?.safety).toBe(true);
    expect(offlineControlProps("legal", safetyEs, [safety], false, "safe_en")?.safety).toBe(true);
    expect(offlineControlProps("legal", other, [], false, "safe_en")?.safety).toBe(false);
  });
});

describe("bring back online route", () => {
  const SECRET = "online route secret";
  beforeEach(() => vi.stubEnv("SESSION_SECRET", SECRET));
  afterEach(() => vi.unstubAllEnvs());
  it("refuses the shared showcase", async () => {
    current.wsId = await setup({ a1: live() });
    await takeOffline(current.wsId, ACTORS.marcus, "a1", REASON);
    current.showcase = true;
    const { POST } = await import("@/app/api/internal/units/[id]/online/route");
    const res = await POST(
      new NextRequest("http://localhost/api/internal/units/a1/online", {
        method: "POST",
        headers: { cookie: `${SESSION_COOKIE}=${signSession("marcus", SECRET)}`, host: "localhost" },
      }),
      { params: Promise.resolve({ id: "a1" }) },
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: INGEST_COPY.showcase });
    current.showcase = false;
    expect((await getUnit(current.wsId, "a1")).retrievable).toBe(false);
  });
});
