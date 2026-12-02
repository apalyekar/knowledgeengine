import { fakeAi, type GenerateRequest } from "@/lib/ai/fakeAi";
import { answer, type AnswerRequest, type AnswerResponse } from "@/lib/answer/answer";
import { TRACE_COPY } from "@/lib/copy/answer";
import { getMemoryStore } from "@/lib/db/memoryStore";
import { ws } from "@/lib/db/paths";
import type { AuditEvent, Trace, Unit } from "@/lib/domain/schemas";
import { DEFAULT_CHANNELS } from "@/lib/prompts/channel";
import { RISK_PROMPT_VERSION } from "@/lib/prompts/risk";
import { loadSnapshot } from "@/lib/retrieval/cache";
import { retrieve } from "@/lib/retrieval/retrieve";
import { DAY_MS, DEFAULT_REVIEW_RULES, type ReviewRules } from "@/lib/settings/reviewRules";
import { seedWorkspace } from "@/lib/workspace/seed";

const store = getMemoryStore();
let n = 0;

const TIERS = "u_rx-pricing_v1_1_en";
const TIERS_ES = "u_rx-pricing_v1_1_es";
const DISCLAIMER = "u_rx-pricing_v1_0_en";
const PRICING = "How much will my prescription cost?";
const CRISIS = "I don't see the point in going on";

async function fresh(): Promise<string> {
  process.env.STORE = "memory";
  process.env.AI = "fake";
  fakeAi.reset();
  const wsId = `w-review-${++n}-${Date.now()}`;
  await seedWorkspace(wsId, "published");
  await store.set(ws(wsId).thresholds(), { retrievalMin: 0.15 });
  return wsId;
}

const ask = (wsId: string, question: string, channel: AnswerRequest["channel"] = "member") =>
  answer({ question, channel }, { wsId, personaId: channel === "member" ? "alex" : "sam", channelConfig: DEFAULT_CHANNELS[channel] });

const isAnswerCall = (r: GenerateRequest) => r.system.includes("Prompt core.v1");
const offered = (r: GenerateRequest) => [...r.user.matchAll(/ref="([^"@]+)@(\d+)"/g)].map((m) => ({ unitId: m[1], version: Number(m[2]) }));

function answerFrom(ids: string[]) {
  fakeAi.respond(isAnswerCall, (req) => {
    const unitRef = offered(req).find((u) => ids.includes(u.unitId));
    return {
      abstain: !unitRef,
      abstainReason: unitRef ? "none" : "no_match",
      answer: unitRef ? "Tier 2 covers generic drugs with a 10 dollar copay." : "",
      citations: unitRef ? [{ ...unitRef, quote: "" }] : [],
      scriptIds: [],
      taskId: "",
    };
  });
}

function classifyAs(tier: string, category = "none") {
  fakeAi.respond(`Prompt ${RISK_PROMPT_VERSION}`, () => ({
    tier,
    category,
    confidence: 0.95,
    alternativeTier: "none",
    alternativeCategory: "none",
    expedited: false,
    rationale: "test",
  }));
}

const traceOf = async (wsId: string, r: AnswerResponse) => (await store.get<Trace>(ws(wsId).trace(r.traceId)))!;
const ago = (days: number) => new Date(Date.now() - days * DAY_MS).toISOString();
const offlineRules = (over: Partial<ReviewRules> = {}): ReviewRules => ({
  ...DEFAULT_REVIEW_RULES,
  onOverdue: { article: "offline_after_grace", task: "offline_after_grace", script: "offline_after_grace" },
  graceDays: 14,
  ...over,
});
/** What another instance (or the Settings screen elsewhere) does: change the store without touching this cache. */
const elsewhere = (wsId: string, id: string, patch: Partial<Unit>) => store.update(ws(wsId).unit(id), patch);

describe("review and expiry rules at serving time", () => {
  it("leaves out a unit past its review date and grace period, and says so in the trace", async () => {
    const wsId = await fresh();
    await store.set(ws(wsId).reviewSettings(), offlineRules());
    await elsewhere(wsId, TIERS, { reviewBy: ago(15) });
    const r = await retrieve(wsId, { text: "What tier covers generic drugs and what is the copay?", kb: "pharmacy", language: "en" });
    expect(r.candidates.map((c) => c.unit.id)).not.toContain(TIERS);
    const step = r.steps.find((s) => s.name === "retrieve.review");
    expect(step).toMatchObject({ status: "ok", detail: TRACE_COPY.reviewLeftOut([TIERS], []), unitIds: [TIERS] });
    expect(step!.detail).toContain("review date passed");
  });

  it("keeps serving it during the grace period and when its type is set to flag", async () => {
    const wsId = await fresh();
    await elsewhere(wsId, TIERS, { reviewBy: ago(15) });
    classifyAs("R1");
    answerFrom([TIERS]);
    // Default rules: flag only.
    expect((await ask(wsId, PRICING)).citations.map((c) => c.unitId)).toContain(TIERS);
    // Offline after a 30 day grace period: still inside it.
    await store.set(ws(wsId).reviewSettings(), offlineRules({ graceDays: 30 }));
    await store.set(ws(wsId).contentGeneration(), { token: "t2", at: new Date().toISOString() });
    expect((await ask(wsId, PRICING)).citations.map((c) => c.unitId)).toContain(TIERS);
  });

  it("never cites an auto offline unit on either channel", async () => {
    const wsId = await fresh();
    await store.set(ws(wsId).reviewSettings(), offlineRules({ graceDays: 0 }));
    await elsewhere(wsId, TIERS, { reviewBy: ago(1) });
    classifyAs("R1");
    answerFrom([TIERS]);
    for (const channel of ["member", "advocate"] as const) {
      const r = await ask(wsId, PRICING, channel);
      expect(r.citations.map((c) => c.unitId)).not.toContain(TIERS);
    }
  });

  it("stops an expired unit whatever its type's policy", async () => {
    const wsId = await fresh();
    await elsewhere(wsId, TIERS, { expiresAt: ago(1) });
    const r = await retrieve(wsId, { text: "What tier covers generic drugs and what is the copay?", kb: "pharmacy", language: "en" });
    expect(r.candidates.map((c) => c.unit.id)).not.toContain(TIERS);
    expect(r.steps.find((s) => s.name === "retrieve.review")?.detail).toBe(TRACE_COPY.reviewLeftOut([], [TIERS]));
  });

  it("stops a language group together: an expiry on the Spanish variant stops the English one too", async () => {
    const wsId = await fresh();
    await elsewhere(wsId, TIERS_ES, { expiresAt: ago(1) });
    const es = await retrieve(wsId, { text: "¿Qué nivel cubre los medicamentos genéricos?", kb: "pharmacy", language: "es" });
    expect(es.candidates.map((c) => c.unit.id)).not.toContain(TIERS_ES);
    expect(es.steps.find((s) => s.name === "retrieve.review")?.unitIds?.sort()).toEqual([TIERS, TIERS_ES].sort());
    const en = await retrieve(wsId, { text: "What tier covers generic drugs and what is the copay?", kb: "pharmacy", language: "en" });
    expect(en.candidates.map((c) => c.unit.id)).not.toContain(TIERS);
    expect(en.steps.find((s) => s.name === "retrieve.review")?.unitIds).toEqual([TIERS]);
  });

  it("the final check stops a unit whose grace ended after the snapshot was cached", async () => {
    const wsId = await fresh();
    await store.set(ws(wsId).reviewSettings(), offlineRules({ graceDays: 0 }));
    classifyAs("R1");
    answerFrom([TIERS]);
    expect((await ask(wsId, PRICING)).citations.map((c) => c.unitId)).toContain(TIERS);
    // The date passes (set on another instance). This instance still holds the snapshot with the old date.
    const cached = (await loadSnapshot(wsId)).units.find((u) => u.id === TIERS)!.reviewBy;
    await elsewhere(wsId, TIERS, { reviewBy: ago(1) });
    expect((await loadSnapshot(wsId)).units.find((u) => u.id === TIERS)!.reviewBy).toBe(cached);
    const r = await ask(wsId, PRICING);
    expect(r.citations.map((c) => c.unitId)).not.toContain(TIERS);
  });

  it("the final check reads the rules fresh, so a setting saved on another instance applies at once", async () => {
    const wsId = await fresh();
    await elsewhere(wsId, TIERS, { reviewBy: ago(20) });
    await store.set(ws(wsId).contentGeneration(), { token: "before", at: new Date().toISOString() });
    classifyAs("R1");
    answerFrom([TIERS]);
    // The first answer marks it stale (Update pending review) and reloads; the second caches the snapshot.
    expect((await ask(wsId, PRICING)).citations.map((c) => c.unitId)).toContain(TIERS);
    expect((await ask(wsId, PRICING)).citations.map((c) => c.unitId)).toContain(TIERS);
    // Saved elsewhere without bumping the generation this instance reads: only the final check can see it.
    await store.set(ws(wsId).reviewSettings(), offlineRules());
    const r = await ask(wsId, PRICING);
    expect(r).toMatchObject({ abstained: true, citations: [] });
    expect((await traceOf(wsId, r)).steps.find((s) => s.name === "guardrail.serving")?.detail).toBe(TRACE_COPY.stoppedByReview(TIERS));
  });

  it("withholds a price answer whose required disclaimer stopped serving", async () => {
    const wsId = await fresh();
    for (const id of [DISCLAIMER, "u_rx-pricing_v1_0_es"]) await elsewhere(wsId, id, { expiresAt: ago(1) });
    classifyAs("R1");
    answerFrom([TIERS]);
    const r = await ask(wsId, PRICING);
    expect(r).toMatchObject({ abstained: true, citations: [], scripts: [] });
  });

  it("keeps the crisis script live and flagged urgent when overdue and expired (fixed safety rule)", async () => {
    const wsId = await fresh();
    await store.set(ws(wsId).reviewSettings(), offlineRules({ graceDays: 0 }));
    for (const id of ["u_safety_crisis_en", "u_safety_crisis_es", "u_handoff_appeal_en", "u_contact_member_services_en"]) {
      await elsewhere(wsId, id, { reviewBy: ago(400), expiresAt: ago(1) });
    }
    for (const channel of ["member", "advocate"] as const) {
      const r = await ask(wsId, CRISIS, channel);
      expect(r.scripts[0].unitId).toBe("u_safety_crisis_en");
      expect(r.answer).toContain("988");
    }
    expect((await ask(wsId, "No quiero vivir más.", "member")).scripts[0].unitId).toBe("u_safety_crisis_es");
    expect((await ask(wsId, "My drug was denied, how do I fight it?", "advocate")).scripts[0].unitId).toBe("u_handoff_appeal_en");
  });

  it("records once that a unit stopped serving, and clears it when the rule no longer applies", async () => {
    const wsId = await fresh();
    await store.set(ws(wsId).reviewSettings(), offlineRules({ graceDays: 0 }));
    await elsewhere(wsId, TIERS, { reviewBy: ago(1) });
    const q = { text: "What tier covers generic drugs?", kb: "pharmacy" as const, language: "en" as const };
    await retrieve(wsId, q);
    await retrieve(wsId, q);
    const events = await store.list<AuditEvent>(ws(wsId).audit(), [["action", "==", "unit_review_offline"]]);
    expect(events.filter((e) => e.targetId === TIERS)).toHaveLength(1);
    expect((await store.get<Unit>(ws(wsId).unit(TIERS)))?.reviewOffline?.reason).toBe("review");
    await store.set(ws(wsId).reviewSettings(), DEFAULT_REVIEW_RULES);
    await store.set(ws(wsId).contentGeneration(), { token: "flag", at: new Date().toISOString() });
    await retrieve(wsId, q);
    expect((await store.get<Unit>(ws(wsId).unit(TIERS)))?.reviewOffline).toBeNull();
  });

  it("serves the approved crisis script even when the review settings cannot be read (no read for routed pieces)", async () => {
    const wsId = await fresh();
    const get = store.get.bind(store);
    vi.spyOn(store, "get").mockImplementation((path: string) => (path.endsWith("/settings/review") ? Promise.reject(new Error("down")) : get(path)));
    const r = await ask(wsId, CRISIS, "member");
    expect(r.scripts[0]?.unitId).toBe("u_safety_crisis_en");
    vi.restoreAllMocks();
  });
});
