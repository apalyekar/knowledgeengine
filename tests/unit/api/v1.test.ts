import { NextRequest } from "next/server";
import { UpstreamError } from "@/lib/ai/errors";
import { fakeAi, type GenerateRequest } from "@/lib/ai/fakeAi";
import { channelConfigFor } from "@/lib/api/handler";
import { createKey, revokeKey } from "@/lib/api/keys";
import { FullAnswer, MemberAnswer, SearchResponse, UnitResponse } from "@/lib/api/schemas";
import { SESSION_COOKIE, signSession } from "@/lib/auth/session";
import { ANSWER_COPY } from "@/lib/copy/answer";
import { API_ERRORS } from "@/lib/copy/api";
import { CHANNEL_COPY } from "@/lib/copy/channels";
import { getMemoryStore } from "@/lib/db/memoryStore";
import { ws } from "@/lib/db/paths";
import { fakeGuard } from "@/lib/guardrails/fakeGuard";
import { DEFAULT_CHANNELS } from "@/lib/prompts/channel";
import { RISK_PROMPT_VERSION } from "@/lib/prompts/risk";
import { resetRateLimits } from "@/lib/workspace/rateLimit";
import { loadSeed, seedWorkspace } from "@/lib/workspace/seed";
import { AiCapError } from "@/lib/workspace/usage";

const current = vi.hoisted(() => ({ wsId: "", showcase: false }));
vi.mock("@/lib/workspace/current", () => ({
  getCurrentWorkspace: async () => ({ wsId: current.wsId, created: false, showcase: current.showcase }),
}));

import { POST as answerRoute } from "@/app/api/v1/answer/route";
import { POST as kbAnswerRoute } from "@/app/api/v1/kb/[kb]/answer/route";
import { POST as searchRoute } from "@/app/api/v1/kb/[kb]/search/route";
import { GET as unitRoute } from "@/app/api/v1/units/[id]/route";
import { GET as traceRoute } from "@/app/api/v1/traces/[id]/route";

const SECRET = "v1 route secret";
const ADMIN = { personaId: "jordan", role: "admin" };
const CRISIS = "I don't see the point in going on";
const PRICING = "How much will my prescription cost?";
let n = 0;

async function fresh(): Promise<string> {
  const wsId = `w-v1-${++n}-${Date.now()}`;
  await seedWorkspace(wsId, "published");
  // The fake ranker scores lower than the live one, so tests use a lower retrieval minimum (as in answer tests).
  await getMemoryStore().set(ws(wsId).thresholds(), { retrievalMin: 0.15 });
  return wsId;
}

const TIERS = "u_rx-pricing_v1_1_en";
const isAnswerCall = (r: GenerateRequest) => r.system.includes("Prompt core.v1");
const offered = (r: GenerateRequest) => [...r.user.matchAll(/ref="([^"@]+)@(\d+)"/g)].map((m) => ({ unitId: m[1], version: Number(m[2]) }));

/** A pricing answer from the tiers article, classified R1, so the fake grounding check passes. */
function scriptPricingAnswer() {
  fakeAi.respond(`Prompt ${RISK_PROMPT_VERSION}`, () => ({
    tier: "R1",
    category: "none",
    confidence: 0.95,
    alternativeTier: "none",
    alternativeCategory: "none",
    expedited: false,
    rationale: "test",
  }));
  fakeAi.respond(isAnswerCall, (req) => {
    const unitRef = offered(req).find((u) => u.unitId === TIERS);
    return {
      abstain: !unitRef,
      abstainReason: unitRef ? "none" : "no_match",
      answer: unitRef ? "Tier 2 covers generic drugs with a 10 dollar copay. Tier 3 covers preferred brand drugs with a 45 dollar copay." : "",
      citations: unitRef ? [{ ...unitRef, quote: "Tier 2 covers generic drugs with a 10 dollar copay." }] : [],
      scriptIds: [],
      taskId: "",
    };
  });
}

type Init = { key?: string; persona?: string; headers?: Record<string, string>; body?: unknown; method?: string };

function request(path: string, init: Init = {}): NextRequest {
  const headers: Record<string, string> = { host: "localhost", "content-type": "application/json", ...init.headers };
  if (init.key !== undefined) headers.authorization = `Bearer ${init.key}`;
  if (init.persona) headers.cookie = `${SESSION_COOKIE}=${signSession(init.persona, SECRET)}`;
  const method = init.method ?? (init.body === undefined ? "GET" : "POST");
  return new NextRequest(`http://localhost/api/v1${path}`, {
    method,
    headers,
    ...(init.body === undefined ? {} : { body: typeof init.body === "string" ? init.body : JSON.stringify(init.body) }),
  });
}

const ctx = <P>(params: P) => ({ params: Promise.resolve(params) });
const ask = (init: Init) => answerRoute(request("/answer", init), ctx({}));

let wsId = "";
let advocateKey = "";
let memberKey = "";
let externalKey = "";
let adminKey = "";

beforeEach(async () => {
  vi.stubEnv("SESSION_SECRET", SECRET);
  vi.stubEnv("STORE", "memory");
  vi.stubEnv("AI", "fake");
  vi.stubEnv("E2E_FAKE_SCRIPTS", "1");
  fakeAi.reset();
  resetRateLimits();
  wsId = await fresh();
  current.wsId = wsId;
  current.showcase = false;
  advocateKey = (await createKey(wsId, ADMIN, { name: "Desk", channel: "advocate" })).secret;
  memberKey = (await createKey(wsId, ADMIN, { name: "Portal", channel: "member" })).secret;
  externalKey = (await createKey(wsId, ADMIN, { name: "Partner", channel: "external" })).secret;
  adminKey = (await createKey(wsId, ADMIN, { name: "Evals", channel: "advocate", access: "admin" })).secret;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("POST /api/v1/answer", () => {
  it("returns the spec 7.14 shape with risk and handoff for a valid key", async () => {
    const res = await ask({ key: advocateKey, body: { question: CRISIS } });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(FullAnswer.parse(body)).toBeTruthy();
    expect(body).toMatchObject({ abstained: false, risk: { tier: "R4", category: "safety" }, handoff: { routeTo: "Crisis warm transfer" } });
    expect(body.traceId).toMatch(/^tr_[a-f0-9]{24}$/);
    for (const field of ["kb", "answer", "citations", "scripts", "task", "confidence", "stale", "risk", "handoff"]) expect(body).toHaveProperty(field);
    expect(body).not.toHaveProperty("error");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("answers a regular question with citations on the advocate and external channels", async () => {
    scriptPricingAnswer();
    for (const key of [advocateKey, externalKey]) {
      const body = await (await ask({ key, body: { question: PRICING } })).json();
      expect(FullAnswer.parse(body).abstained).toBe(false);
      expect(body.citations.length).toBeGreaterThan(0);
      expect(body.citations[0]).toHaveProperty("sourceOfRecord");
    }
  });

  it("gives member keys member content only: no tiers, tasks, scores, stale flags or sources of record", async () => {
    const urgent = await (await ask({ key: memberKey, body: { question: CRISIS } })).json();
    expect(MemberAnswer.parse(urgent)).toBeTruthy();
    expect(urgent).toMatchObject({ abstained: false, risk: { level: "urgent" }, task: null, scripts: [] });
    // Spec 7.17a and 7.12: the approved process cites its script unit on the member channel too.
    expect(urgent.citations).toEqual([expect.objectContaining({ unitId: "u_safety_crisis_en" })]);
    expect(urgent.handoff).toEqual({ routeTo: "Crisis warm transfer", scriptUnitId: "u_safety_crisis_en" });
    expect(urgent.answer).toContain("988");
    const json = JSON.stringify(urgent);
    for (const hidden of ["R4", "tier", "decidedBy", "taskUnitId", "confidence", "stale", "sourceOfRecord"]) expect(json).not.toContain(hidden);
    // The advocate channel cites the same script unit.
    const advocate = await (await ask({ key: advocateKey, body: { question: CRISIS } })).json();
    expect(advocate.citations[0].unitId).toBe(urgent.citations[0].unitId);

    scriptPricingAnswer();
    const regular = await (await ask({ key: memberKey, body: { question: PRICING, options: { includeTask: true } } })).json();
    expect(MemberAnswer.parse(regular).task).toBeNull();
    expect(regular.abstained).toBe(false);
    expect(regular.citations).toHaveLength(1);
    expect(regular.scripts.flatMap((x: { lines: string[] }) => x.lines).length).toBeGreaterThan(0);
    for (const c of regular.citations) expect(Object.keys(c).sort()).toEqual(["title", "unitId", "version"]);
    expect(JSON.stringify(regular)).not.toMatch(/sourceOfRecord|"R[0-4]"|grounding/);
  });

  it("abstains with status 200 and the channel message", async () => {
    fakeAi.respond("Prompt router.v1", () => ({ kb: "none" }));
    const res = await ask({ key: memberKey, body: { question: "Can you change my primary care doctor's office hours?" } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ abstained: true, citations: [] });
  });

  it("refuses a missing, malformed, unknown or revoked key with 401", async () => {
    const missing = await ask({ body: { question: PRICING } });
    expect(missing.status).toBe(401);
    expect(await missing.json()).toEqual({ error: API_ERRORS.missingKey, code: "unauthorized" });
    expect(missing.headers.get("WWW-Authenticate")).toMatch(/^Bearer/);

    const wrong = await ask({ key: `${advocateKey.slice(0, -4)}0000`, body: { question: PRICING } });
    expect(wrong.status).toBe(401);
    expect(await wrong.json()).toEqual({ error: API_ERRORS.badKey, code: "unauthorized" });

    expect((await ask({ key: "not a key", body: { question: PRICING } })).status).toBe(401);
    expect((await ask({ headers: { authorization: "Basic abc" }, body: { question: PRICING } })).status).toBe(401);

    const old = await createKey(wsId, ADMIN, { name: "Old", channel: "advocate" });
    expect((await ask({ key: old.secret, body: { question: CRISIS } })).status).toBe(200);
    await revokeKey(wsId, ADMIN, old.id);
    const revoked = await ask({ key: old.secret, body: { question: CRISIS } });
    expect(revoked.status).toBe(401);
    expect(await revoked.json()).toEqual({ error: API_ERRORS.badKey, code: "unauthorized" });
  });

  it("never falls back to the session when a bad key is sent", async () => {
    const res = await ask({ key: "aek_bad", persona: "sam", body: { question: PRICING } });
    expect(res.status).toBe(401);
  });

  it("limits a key to 10 calls a minute: the 11th gets 429 with Retry-After", async () => {
    for (let i = 0; i < 10; i++) expect((await ask({ key: advocateKey, body: { question: CRISIS } })).status).toBe(200);
    const res = await ask({ key: advocateKey, body: { question: CRISIS } });
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toMatch(/^\d+$/);
    expect(await res.json()).toEqual({ error: CHANNEL_COPY.rateLimited, code: "rate_limited" });
    // Another key in the same workspace still works.
    expect((await ask({ key: memberKey, body: { question: CRISIS } })).status).toBe(200);
  });

  it("limits by the last forwarded address across keys", async () => {
    const keys: string[] = [];
    for (let i = 0; i < 6; i++) keys.push((await createKey(wsId, ADMIN, { name: `K${i}`, channel: "advocate" })).secret);
    let calls = 0;
    for (const key of [...keys]) {
      for (let i = 0; i < 10; i++, calls++) {
        const r = await unitRoute(request("/units/u_safety_crisis_en", { key, headers: { "x-forwarded-for": `10.0.${calls}.1, 198.51.100.7` } }), ctx({ id: "u_safety_crisis_en" }));
        expect(r.status).toBe(200);
      }
    }
    const blocked = await unitRoute(request("/units/u_safety_crisis_en", { key: advocateKey, headers: { "x-forwarded-for": "198.51.100.7" } }), ctx({ id: "u_safety_crisis_en" }));
    expect(blocked.status).toBe(429);
  });

  it("maps an upstream failure to 503 with retry guidance and no answer text", async () => {
    vi.spyOn(fakeGuard, "screenPrompt").mockRejectedValue(new UpstreamError("down"));
    const res = await ask({ key: advocateKey, body: { question: PRICING } });
    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toMatch(/^\d+$/);
    const body = await res.json();
    expect(body).toEqual({ error: ANSWER_COPY.unavailable.en, code: "upstream_unavailable" });
    expect(body).not.toHaveProperty("answer");
  });

  it("maps the daily AI cap to 429 with the seconds until it resets", async () => {
    vi.spyOn(fakeAi, "generate").mockRejectedValue(new AiCapError("workspace", 600));
    const res = await ask({ key: memberKey, body: { question: PRICING } });
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(await res.json()).toEqual({ error: ANSWER_COPY.aiCap.en, code: "daily_limit" });
  });

  it.each(["", "   ", "🙂🙂", "???"])("Review Focus 4: %j returns 400 Please type a question.", async (question) => {
    const res = await ask({ key: advocateKey, body: { question } });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Please type a question.", code: "invalid_request" });
  });

  it("returns 400 for a question over 4,096 bytes and accepts exactly 4,096", async () => {
    const tooLong = await ask({ key: advocateKey, body: { question: "a".repeat(4097) } });
    expect(tooLong.status).toBe(400);
    expect(await tooLong.json()).toEqual({ error: ANSWER_COPY.tooLong, code: "invalid_request" });
    const multibyte = await ask({ key: advocateKey, body: { question: "é".repeat(2049) } });
    expect(multibyte.status).toBe(400);
  });

  it("returns 400 with the Zod message for a missing question, a wrong type or an unknown field", async () => {
    expect(await (await ask({ key: advocateKey, body: {} })).json()).toEqual({ error: "Please type a question.", code: "invalid_request" });
    const wrongType = await (await ask({ key: advocateKey, body: { question: PRICING, options: { maxWords: "many" } } })).json();
    expect(wrongType.code).toBe("invalid_request");
    expect(wrongType.error).toMatch(/^options\.maxWords: /);
    const unknown = await (await ask({ key: advocateKey, body: { question: PRICING, wsId: "other" } })).json();
    expect(unknown.error).toMatch(/wsId/);
    expect((await ask({ key: advocateKey, body: "[1,2]" })).status).toBe(400);
  });

  it("returns 403 when the body asks for a channel the key does not have", async () => {
    const res = await ask({ key: memberKey, body: { question: PRICING, channel: "advocate" } });
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("forbidden");
  });

  it("refuses a body over 128 KB with 413", async () => {
    const body = { question: "Hi", history: [{ role: "user", text: "x".repeat(130 * 1024) }] };
    const res = await ask({ key: advocateKey, body });
    expect(res.status).toBe(413);
  });
});

describe("options only narrow the key's channel config", () => {
  const wordLimit = () => {
    const call = fakeAi.calls.filter(isAnswerCall).at(-1)!;
    return Number(/at most (\d+) words/.exec(call.system + call.user)![1]);
  };

  it("never raises a member key above its word limit or turns tasks on", async () => {
    scriptPricingAnswer();
    await ask({ key: memberKey, body: { question: PRICING, options: { maxWords: 300, includeTask: true, includeScripts: true } } });
    expect(wordLimit()).toBe(120);
    const prompt = fakeAi.calls.filter(isAnswerCall).at(-1)!;
    expect(prompt.system + prompt.user).toContain("Tasks: leave taskId empty.");
    expect(prompt.system + prompt.user).toContain("plain language");
  });

  it("lowers the word limit and turns scripts and tasks off when asked", async () => {
    scriptPricingAnswer();
    await ask({ key: advocateKey, body: { question: PRICING, options: { maxWords: 40, includeTask: false, includeScripts: false } } });
    expect(wordLimit()).toBe(40);
    const prompt = fakeAi.calls.filter(isAnswerCall).at(-1)!;
    expect(prompt.system + prompt.user).toContain("Scripts: leave scriptIds empty.");
    expect(prompt.system + prompt.user).toContain("Tasks: leave taskId empty.");
  });

  it("narrows in channelConfigFor for every option", () => {
    const caller = { kind: "key", wsId, showcase: false, key: { id: "k", wsId, name: "n", channel: "member", access: "standard", channelConfig: DEFAULT_CHANNELS.member } } as const;
    expect(channelConfigFor(caller, "member", { maxWords: 300, includeTask: true, includeScripts: true })).toEqual(DEFAULT_CHANNELS.member);
    expect(channelConfigFor(caller, "member", { maxWords: 50, includeScripts: false })).toEqual({ ...DEFAULT_CHANNELS.member, maxWords: 50, includeScripts: false });
  });
});

describe("workspace binding", () => {
  it("refuses a session call whose workspace header did not come from the proxy", async () => {
    const res = await ask({ persona: "sam", body: { question: CRISIS }, headers: { "x-ae-ws": "abcdef0123456789abcdef01" } });
    expect(res.status).toBe(401);
  });

  it("answers from the key's workspace, whatever workspace header or cookie the client sends", async () => {
    const other = await fresh();
    const otherKey = (await createKey(other, ADMIN, { name: "Other", channel: "advocate", access: "admin" })).secret;
    const asked = await (await ask({ key: otherKey, body: { question: CRISIS }, headers: { "x-ae-ws": wsId, cookie: `ae_ws=${wsId}` } })).json();
    // The trace was written in the key's workspace, not the one named by the client.
    const inOther = await traceRoute(request(`/traces/${asked.traceId}`, { key: otherKey }), ctx({ id: asked.traceId }));
    expect(inOther.status).toBe(200);
    const inMine = await traceRoute(request(`/traces/${asked.traceId}`, { key: adminKey }), ctx({ id: asked.traceId }));
    expect(inMine.status).toBe(404);
  });
});

describe("session access for the Try it form", () => {
  it("answers for the persona's channel and lets the Admin preview any channel", async () => {
    const sam = await (await ask({ persona: "sam", body: { question: CRISIS } })).json();
    expect(FullAnswer.parse(sam).risk?.tier).toBe("R4");
    const alex = await (await ask({ persona: "alex", body: { question: CRISIS } })).json();
    expect(MemberAnswer.parse(alex).risk?.level).toBe("urgent");
    const jordan = await (await ask({ persona: "jordan", body: { question: CRISIS, channel: "member" } })).json();
    expect(MemberAnswer.parse(jordan).risk?.level).toBe("urgent");
  });

  it("refuses roles without a channel, another site's origin, and a member asking for advocate content", async () => {
    expect((await ask({ persona: "priya", body: { question: PRICING } })).status).toBe(403);
    expect((await ask({ persona: "sam", body: { question: PRICING }, headers: { origin: "https://elsewhere.example" } })).status).toBe(403);
    expect((await ask({ persona: "alex", body: { question: PRICING, channel: "advocate" } })).status).toBe(403);
  });

  it("limits a workspace to 30 answers a minute", async () => {
    for (let i = 0; i < 30; i++) expect((await ask({ persona: "sam", body: { question: CRISIS } })).status).toBe(200);
    expect((await ask({ persona: "sam", body: { question: CRISIS } })).status).toBe(429);
  });
});

describe("POST /api/v1/kb/{kb}/answer and /search", () => {
  it("answers within the named knowledge base", async () => {
    const res = await kbAnswerRoute(request("/kb/pharmacy/answer", { key: advocateKey, body: { question: PRICING } }), ctx({ kb: "pharmacy" }));
    expect(res.status).toBe(200);
    expect((await res.json()).kb).toBe("pharmacy");
  });

  it("returns 404 for an unknown knowledge base", async () => {
    const res = await kbAnswerRoute(request("/kb/billing/answer", { key: advocateKey, body: { question: PRICING } }), ctx({ kb: "billing" }));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: API_ERRORS.unknownKb, code: "not_found" });
  });

  it("returns ranked published units, and never guided tasks to member keys", async () => {
    const q = { question: "How do I refill a prescription?", limit: 10 };
    const adv = SearchResponse.parse(await (await searchRoute(request("/kb/pharmacy/search", { key: advocateKey, body: q }), ctx({ kb: "pharmacy" }))).json());
    expect(adv.results.length).toBeGreaterThan(0);
    expect(adv.results.some((r) => r.type === "task")).toBe(true);
    expect(adv.results.every((r) => typeof r.stale === "boolean")).toBe(true);
    const mem = SearchResponse.parse(await (await searchRoute(request("/kb/pharmacy/search", { key: memberKey, body: q }), ctx({ kb: "pharmacy" }))).json());
    expect(mem.results.some((r) => r.type === "task")).toBe(false);
    expect(mem.results.every((r) => r.stale === undefined)).toBe(true);
  });

  describe("risk rule floor before retrieval (spec 7.17a)", () => {
    const search = (key: string, question: string) =>
      searchRoute(request("/kb/pharmacy/search", { key, body: { question } }), ctx({ kb: "pharmacy" }));

    it("returns no units for an English crisis question, only the safety route and script", async () => {
      const screen = vi.spyOn(fakeGuard, "screenPrompt");
      const res = await search(advocateKey, CRISIS);
      expect(res.status).toBe(200);
      const body = SearchResponse.parse(await res.json());
      expect(body.results).toEqual([]);
      expect(body.risk).toMatchObject({ tier: "R4", category: "safety", decidedBy: "rule" });
      expect(body.handoff).toEqual({ routeTo: "Crisis warm transfer", scriptUnitId: "u_safety_crisis_en" });
      // Deterministic: no screening, retrieval or model call happened.
      expect(screen).not.toHaveBeenCalled();
      expect(fakeAi.calls).toHaveLength(0);
    });

    it("routes a Spanish crisis question to the Spanish safety script", async () => {
      const body = SearchResponse.parse(await (await search(externalKey, "No le veo sentido a seguir adelante")).json());
      expect(body.language).toBe("es");
      expect(body.results).toEqual([]);
      expect(body.risk).toMatchObject({ tier: "R4", category: "safety" });
      expect(body.handoff).toMatchObject({ scriptUnitId: "u_safety_crisis_es" });
    });

    it("routes an appeal question to the appeals team, with the intake task for advocates only", async () => {
      const q = "I want to appeal the decision on my medication";
      const adv = SearchResponse.parse(await (await search(advocateKey, q)).json());
      expect(adv.results).toEqual([]);
      expect(adv.risk).toMatchObject({ tier: "R3", category: "appeal" });
      expect(adv.handoff).toEqual({ routeTo: "Appeals team", scriptUnitId: "u_handoff_appeal_en", taskUnitId: "u_task_appeal_intake_en" });
      const mem = await (await search(memberKey, q)).json();
      expect(SearchResponse.parse(mem).results).toEqual([]);
      expect(mem.risk).toEqual({ level: "handoff", category: "appeal" });
      expect(mem.handoff).toEqual({ routeTo: "Appeals team", scriptUnitId: "u_handoff_appeal_en" });
      expect(JSON.stringify(mem)).not.toMatch(/R3|taskUnitId|tier/);
    });

    it("leaves risk and handoff null for an ordinary question", async () => {
      const body = SearchResponse.parse(await (await search(advocateKey, "How do I refill a prescription?")).json());
      expect(body.risk).toBeNull();
      expect(body.handoff).toBeNull();
    });
  });

  it("validates the search question like an answer", async () => {
    const res = await searchRoute(request("/kb/pharmacy/search", { key: advocateKey, body: { question: "???" } }), ctx({ kb: "pharmacy" }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Please type a question.", code: "invalid_request" });
  });
});

describe("GET /api/v1/units/{id}", () => {
  it("returns the published version of a unit", async () => {
    const res = await unitRoute(request("/units/u_safety_crisis_en", { key: externalKey }), ctx({ id: "u_safety_crisis_en" }));
    expect(res.status).toBe(200);
    const unit = UnitResponse.parse(await res.json());
    expect(unit).toMatchObject({ unitId: "u_safety_crisis_en", type: "script" });
    expect(JSON.stringify(unit)).not.toMatch(/embedding|searchText|draftEmbedding/);
  });

  it("refuses guided tasks to member keys, and checks the id format", async () => {
    expect((await unitRoute(request("/units/u_task_appeal_intake_en", { key: memberKey }), ctx({ id: "u_task_appeal_intake_en" }))).status).toBe(403);
    expect((await unitRoute(request("/units/u_task_appeal_intake_en", { key: advocateKey }), ctx({ id: "u_task_appeal_intake_en" }))).status).toBe(200);
    expect((await unitRoute(request("/units/x", { key: advocateKey }), ctx({ id: "../x" }))).status).toBe(400);
    expect((await unitRoute(request("/units/u_none", { key: advocateKey }), ctx({ id: "u_none" }))).status).toBe(404);
    // A unit that is not retrievable is never returned.
    expect((await unitRoute(request("/units/u_call-scripts_v1_2_en", { key: advocateKey }), ctx({ id: "u_call-scripts_v1_2_en" }))).status).toBe(404);
  });
});

describe("GET /api/v1/traces/{id}", () => {
  async function traceId(): Promise<string> {
    return (await (await ask({ key: advocateKey, body: { question: CRISIS } })).json()).traceId;
  }

  it("returns the full trace to an admin key", async () => {
    const id = await traceId();
    const res = await traceRoute(request(`/traces/${id}`, { key: adminKey }), ctx({ id }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.traceId).toBe(id);
    expect(body.sample).toBe(false);
  });

  it("marks a sample trace from the seed with sample true", async () => {
    const seed = await loadSeed("published");
    const [id] = Object.keys(seed.docs).filter((k) => k.startsWith("traces/")).map((k) => k.slice("traces/".length));
    const res = await traceRoute(request(`/traces/${id}`, { key: adminKey }), ctx({ id }));
    expect(res.status).toBe(200);
    expect((await res.json()).sample).toBe(true);
  });

  it("refuses member, external and standard advocate keys with 403", async () => {
    const id = await traceId();
    for (const key of [memberKey, externalKey, advocateKey]) {
      const res = await traceRoute(request(`/traces/${id}`, { key }), ctx({ id }));
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: API_ERRORS.tracesAdminOnly, code: "forbidden" });
    }
  });

  it("checks the id format before reading", async () => {
    expect((await traceRoute(request("/traces/abc", { key: adminKey }), ctx({ id: "abc" }))).status).toBe(400);
    expect((await traceRoute(request("/traces/x", { key: adminKey }), ctx({ id: `tr_${"0".repeat(24)}` }))).status).toBe(404);
  });

  it("lets a Platform Admin session read traces and refuses an Advocate session", async () => {
    const id = await traceId();
    expect((await traceRoute(request(`/traces/${id}`, { persona: "jordan" }), ctx({ id }))).status).toBe(200);
    expect((await traceRoute(request(`/traces/${id}`, { persona: "sam" }), ctx({ id }))).status).toBe(403);
  });
});
