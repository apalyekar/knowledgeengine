import { fakeAi, type GenerateRequest } from "@/lib/ai/fakeAi";
import { UpstreamError } from "@/lib/ai/errors";
import { answer, type AnswerRequest, type AnswerResponse } from "@/lib/answer/answer";
import { ANSWER_COPY, HANDOFF_FALLBACK, TRACE_COPY } from "@/lib/copy/answer";
import { getMemoryStore } from "@/lib/db/memoryStore";
import { ws } from "@/lib/db/paths";
import type { Trace, Unit } from "@/lib/domain/schemas";
import { bringOnline, takeOffline } from "@/lib/governance/offline";
import { removeSource } from "@/lib/governance/sources";
import { fakeGuard } from "@/lib/guardrails/fakeGuard";
import { DEFAULT_CHANNELS } from "@/lib/prompts/channel";
import { RISK_PROMPT_VERSION } from "@/lib/prompts/risk";
import { CACHE_TTL_MS, MAX_CACHED_WORKSPACES, cachedWorkspaceCount, loadSnapshot } from "@/lib/retrieval/cache";
import { bumpContentGeneration, readContentGeneration } from "@/lib/retrieval/generation";
import { AiCapError } from "@/lib/workspace/usage";
import { seedWorkspace } from "@/lib/workspace/seed";
import { ACTORS } from "../governance/helpers";

const store = getMemoryStore();
let n = 0;

const TIERS = "u_rx-pricing_v1_1_en";
const DISCLAIMER = "u_rx-pricing_v1_0_en";
const PRICE_TASK = "u_rx-pricing_v1_4_en";
const PRICING = "How much will my prescription cost?";
const APPEAL = "My drug was denied, how do I fight it?";
const APPEAL_SCRIPT = "u_handoff_appeal_en";
const REASON = "Wording is under legal review this week.";

async function fresh(): Promise<string> {
  process.env.STORE = "memory";
  process.env.AI = "fake";
  fakeAi.reset();
  const wsId = `w-guard-${++n}-${Date.now()}`;
  await seedWorkspace(wsId, "published");
  await store.set(ws(wsId).thresholds(), { retrievalMin: 0.15 });
  return wsId;
}

const ask = (wsId: string, question: string, channel: AnswerRequest["channel"] = "member", extra: Partial<AnswerRequest> = {}) =>
  answer({ question, channel, ...extra }, { wsId, personaId: channel === "member" ? "alex" : "sam", channelConfig: DEFAULT_CHANNELS[channel] });

const isAnswerCall = (r: GenerateRequest) => r.system.includes("Prompt core.v1");
const offered = (r: GenerateRequest) => [...r.user.matchAll(/ref="([^"@]+)@(\d+)"/g)].map((m) => ({ unitId: m[1], version: Number(m[2]) }));

/** The model answers from the first offered piece among `ids`, quoting its title so grounding passes. */
function answerFrom(ids: string[]) {
  fakeAi.respond(isAnswerCall, (req) => {
    const unitRef = offered(req).find((u) => ids.includes(u.unitId));
    const text = unitRef === undefined ? "" : unitRef.unitId === TIERS ? "Tier 2 covers generic drugs with a 10 dollar copay." : "Ask the member for the drug name, the dose, and how many days the supply should last. Search the drug list to find the tier of the drug.";
    return {
      abstain: !unitRef,
      abstainReason: unitRef ? "none" : "no_match",
      answer: text,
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

/** What another Cloud Run instance does: change the store directly, without touching this instance's cache. */
const elsewhere = (wsId: string, id: string, patch: Partial<Unit>) => store.update(ws(wsId).unit(id), patch);

afterEach(() => {
  vi.restoreAllMocks();
});

describe("content generation: changes reach every instance at once", () => {
  it("reloads a cached snapshot when the generation changes, and only then", async () => {
    const wsId = await fresh();
    expect((await loadSnapshot(wsId)).units.map((u) => u.id)).toContain(TIERS);
    await elsewhere(wsId, TIERS, { retrievable: false });
    // Same generation: this instance still holds the old snapshot (up to 60 seconds).
    expect((await loadSnapshot(wsId)).units.map((u) => u.id)).toContain(TIERS);
    await bumpContentGeneration(store, wsId);
    expect((await loadSnapshot(wsId)).units.map((u) => u.id)).not.toContain(TIERS);
  });

  it("is bumped by take offline, bring back online, document removal and reset", async () => {
    const wsId = await fresh();
    const seen = new Set([await readContentGeneration(wsId)]);
    const expectNew = async () => {
      const token = await readContentGeneration(wsId);
      expect(token).not.toBe("");
      expect(seen.has(token)).toBe(false);
      seen.add(token);
    };
    await takeOffline(wsId, ACTORS.marcus, TIERS, REASON);
    await expectNew();
    await bringOnline(wsId, ACTORS.marcus, TIERS);
    await expectNew();
    await removeSource(wsId, ACTORS.dana, "rx-pricing");
    await expectNew();
    await seedWorkspace(wsId, "published");
    await expectNew();
  });

  it("does not reuse the cache when the generation cannot be read", async () => {
    const wsId = await fresh();
    await loadSnapshot(wsId);
    await elsewhere(wsId, TIERS, { retrievable: false });
    const get = store.get.bind(store);
    vi.spyOn(store, "get").mockImplementation((path: string) => (path.endsWith("/meta/contentGeneration") ? Promise.reject(new Error("down")) : get(path)));
    expect((await loadSnapshot(wsId)).units.map((u) => u.id)).not.toContain(TIERS);
  });
});

describe("retrieval cache bounds", () => {
  it("sweeps expired entries on insert and caps the workspaces held", async () => {
    process.env.STORE = "memory";
    const base = Date.now() + 10 * CACHE_TTL_MS;
    for (let i = 0; i < MAX_CACHED_WORKSPACES + 20; i++) await loadSnapshot(`w-cap-${n}-${i}`, base);
    expect(cachedWorkspaceCount()).toBeLessThanOrEqual(MAX_CACHED_WORKSPACES);
    await loadSnapshot(`w-cap-${n}-late`, base + CACHE_TTL_MS + 1);
    expect(cachedWorkspaceCount()).toBe(1);
  });
});

describe("final guard: pieces read again before an answer goes out", () => {
  it("withholds a price answer when its disclaimer stopped serving on another instance", async () => {
    const wsId = await fresh();
    classifyAs("R1");
    answerFrom([TIERS]);
    expect((await ask(wsId, PRICING)).scripts.map((s) => s.unitId)).toContain(DISCLAIMER);
    await elsewhere(wsId, DISCLAIMER, { retrievable: false });
    // This instance's snapshot still lists it, so only the final guard can catch it.
    expect((await loadSnapshot(wsId)).units.map((u) => u.id)).toContain(DISCLAIMER);
    const r = await ask(wsId, PRICING);
    expect(r).toMatchObject({ abstained: true, abstainReason: "insufficient_support", scripts: [], citations: [] });
    const steps = (await traceOf(wsId, r)).steps;
    expect(steps.find((s) => s.name === "guardrail.serving")).toMatchObject({ status: "abstain", detail: TRACE_COPY.noLongerServed(DISCLAIMER) });
    expect(steps.some((s) => s.name === "guardrail.disclaimer" && s.detail === TRACE_COPY.disclaimerWithheld)).toBe(true);
  });

  it("declines when a cited piece was retired on another instance", async () => {
    const wsId = await fresh();
    classifyAs("R1");
    answerFrom([TIERS]);
    expect((await ask(wsId, PRICING)).abstained).toBe(false);
    await elsewhere(wsId, TIERS, { status: "retired", retrievable: false });
    const r = await ask(wsId, PRICING);
    expect(r).toMatchObject({ abstained: true, citations: [] });
    expect((await traceOf(wsId, r)).steps.some((s) => s.name === "guardrail.serving" && s.detail.includes(TIERS))).toBe(true);
  });

  it("declines when a cited piece was taken offline on another instance", async () => {
    const wsId = await fresh();
    classifyAs("R1");
    answerFrom([TIERS]);
    await ask(wsId, PRICING);
    await elsewhere(wsId, TIERS, { offline: { at: "x", by: "marcus", role: "reviewer", reason: REASON, publishedVersion: 1, publishedHash: "h" } });
    expect((await ask(wsId, PRICING)).abstained).toBe(true);
  });

  it("fails closed when the guard read fails", async () => {
    const wsId = await fresh();
    classifyAs("R1");
    answerFrom([TIERS]);
    vi.spyOn(store, "getAll").mockRejectedValue(new Error("down"));
    const r = await ask(wsId, PRICING);
    expect(r).toMatchObject({ abstained: true, abstainReason: "error", citations: [] });
  });

  it("serves the committed handoff message when the handoff script stopped serving on another instance", async () => {
    const wsId = await fresh();
    fakeAi.respond(`Prompt ${RISK_PROMPT_VERSION}`, () => {
      throw new AiCapError("workspace", 600);
    });
    expect((await ask(wsId, APPEAL, "advocate")).scripts[0].unitId).toBe(APPEAL_SCRIPT);
    await elsewhere(wsId, APPEAL_SCRIPT, { status: "retired", retrievable: false });
    const r = await ask(wsId, APPEAL, "advocate");
    expect(r).toMatchObject({ abstained: false, scripts: [], answer: HANDOFF_FALLBACK.en.join(" ") });
    expect(r.handoff).not.toBeNull();
  });
});

describe("a removed document never takes a price answer's disclaimer with it", () => {
  it("keeps the disclaimer serving for the price task from another document, so the answer carries it", async () => {
    const wsId = await fresh();
    // The disclaimer pair comes only from the pricing explainer; the price task pair moves to another document.
    for (const id of [DISCLAIMER, "u_rx-pricing_v1_0_es"]) {
      const u = (await store.get<Unit>(ws(wsId).unit(id)))!;
      await store.update(ws(wsId).unit(id), { sourceRefs: u.sourceRefs.filter((r) => r.sourceId === "rx-pricing") });
    }
    for (const id of [PRICE_TASK, "u_rx-pricing_v1_4_es"]) {
      const u = (await store.get<Unit>(ws(wsId).unit(id)))!;
      await store.update(ws(wsId).unit(id), { sourceRefs: u.sourceRefs.map((r) => ({ ...r, sourceId: "call-scripts" })) });
    }
    const r = await removeSource(wsId, ACTORS.dana, "rx-pricing");
    expect(r.held).toEqual(expect.arrayContaining([DISCLAIMER, "u_rx-pricing_v1_0_es"]));
    classifyAs("R1");
    answerFrom([PRICE_TASK]);
    const res = await ask(wsId, "How do I check a drug price before quoting it?", "advocate", { kb: "pharmacy" });
    expect(res.abstained).toBe(false);
    expect(res.scripts.map((s) => s.unitId)).toContain(DISCLAIMER);
    expect(res.citations.map((c) => c.unitId)).not.toContain(TIERS);
  });
});

describe("a failure before risk is decided", () => {
  it("serves the R3 handoff when the input screen fails and the rule floor matched R3", async () => {
    const wsId = await fresh();
    vi.spyOn(fakeGuard, "screenPrompt").mockRejectedValue(new UpstreamError("down"));
    const r = await ask(wsId, APPEAL, "member");
    expect(r).toMatchObject({ abstained: false, risk: { tier: "R3" } });
    expect(r.scripts[0].unitId).toBe(APPEAL_SCRIPT);
    expect(r.handoff?.scriptUnitId).toBe(APPEAL_SCRIPT);
    expect((await traceOf(wsId, r)).steps.some((s) => s.detail === TRACE_COPY.failedBeforeRisk)).toBe(true);
  });

  it("serves the R3 handoff when the personal information scrub fails and the rule floor matched R3", async () => {
    const wsId = await fresh();
    vi.spyOn(fakeGuard, "deidentify").mockRejectedValue(new UpstreamError("down"));
    const r = await ask(wsId, APPEAL, "advocate");
    expect(r).toMatchObject({ abstained: false, risk: { tier: "R3" } });
    expect(r.scripts[0].unitId).toBe(APPEAL_SCRIPT);
  });

  it("shows the unavailable copy with the emergency and crisis lines when no handoff rule matched", async () => {
    const wsId = await fresh();
    vi.spyOn(fakeGuard, "screenPrompt").mockRejectedValue(new UpstreamError("down"));
    for (const channel of ["member", "advocate"] as const) {
      const r = await ask(wsId, PRICING, channel);
      expect(r).toMatchObject({ abstained: true, abstainReason: "error", error: "upstream", answer: ANSWER_COPY.unavailable.en });
    }
    const es = await ask(wsId, "¿Cuánto costará mi receta?", "member", { language: "es" });
    expect(es.answer).toBe(ANSWER_COPY.unavailable.es);
    expect(ANSWER_COPY.unavailable.en).toContain("If this is an emergency, call 911. If you are in crisis, call or text 988.");
    expect(ANSWER_COPY.unavailable.es).toContain("Si es una emergencia, llame al 911. Si está en crisis, llame o envíe un mensaje de texto al 988.");
    for (const lang of ["en", "es"] as const) expect(ANSWER_COPY.unavailable[lang]).not.toMatch(/[-–—]/);
  });

  it("still serves R4 before any screen call", async () => {
    const wsId = await fresh();
    const screen = vi.spyOn(fakeGuard, "screenPrompt").mockRejectedValue(new UpstreamError("down"));
    const r = await ask(wsId, "I don't see the point in going on", "member");
    expect(r.risk?.tier).toBe("R4");
    expect(screen).not.toHaveBeenCalled();
  });
});
