import { NextRequest } from "next/server";
import { fakeAi } from "@/lib/ai/fakeAi";
import { scriptedResponse } from "@/lib/ai/fakeScript";
import { SESSION_COOKIE, signSession } from "@/lib/auth/session";
import { ABSTAIN_COPY, ANSWER_COPY } from "@/lib/copy/answer";
import { CHANNEL_COPY } from "@/lib/copy/channels";
import { INGEST_COPY } from "@/lib/copy/ingest";
import { getMemoryStore } from "@/lib/db/memoryStore";
import { ws } from "@/lib/db/paths";
import type { AuditEvent, Thresholds } from "@/lib/domain/schemas";
import { resetRateLimits } from "@/lib/workspace/rateLimit";
import { seedWorkspace } from "@/lib/workspace/seed";
import { AiCapError } from "@/lib/workspace/usage";

const current = vi.hoisted(() => ({ wsId: "", showcase: false }));
vi.mock("@/lib/workspace/current", () => ({
  getCurrentWorkspace: async () => ({ wsId: current.wsId, created: false, showcase: current.showcase }),
}));

import { POST as answerRoute } from "@/app/api/internal/answer/route";
import { POST as fakeAiRoute } from "@/app/api/internal/dev/fake-ai/route";

const SECRET = "answer route secret";
const store = getMemoryStore();
let n = 0;

function req(personaId: string, body: unknown, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest("http://localhost/api/internal/answer", {
    method: "POST",
    headers: { cookie: `${SESSION_COOKIE}=${signSession(personaId, SECRET)}`, host: "localhost", "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

async function fresh(): Promise<string> {
  const wsId = `w-answer-route-${++n}-${Date.now()}`;
  await seedWorkspace(wsId, "published");
  return wsId;
}

const CRISIS = "I don't see the point in going on";

beforeEach(async () => {
  vi.stubEnv("SESSION_SECRET", SECRET);
  vi.stubEnv("STORE", "memory");
  vi.stubEnv("AI", "fake");
  vi.stubEnv("E2E_FAKE_SCRIPTS", "1");
  fakeAi.reset();
  resetRateLimits();
  current.showcase = false;
  current.wsId = await fresh();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("answer route", () => {
  it("gives the Advocate the full response with the trace id, risk and handoff", async () => {
    const res = await answerRoute(req("sam", { question: CRISIS }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ abstained: false, risk: { tier: "R4", category: "safety" }, handoff: { routeTo: "Crisis warm transfer" } });
    expect(body.traceId).toMatch(/^tr_/);
    expect(body.scripts[0].unitId).toBe("u_safety_crisis_en");
  });

  it("gives the member chat the member view only, with no ids, tiers or trace", async () => {
    const res = await answerRoute(req("alex", { question: CRISIS, channel: "advocate" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.kind).toBe("urgent");
    expect(body.verbatim.flat().join(" ")).toContain("988");
    const json = JSON.stringify(body);
    for (const hidden of ["traceId", "u_safety", "R4", "risk", "handoff", "task"]) expect(json).not.toContain(hidden);
  });

  it("lets the Admin choose either channel", async () => {
    const member = await (await answerRoute(req("jordan", { question: CRISIS, channel: "member" }))).json();
    expect(member.kind).toBe("urgent");
    const advocate = await (await answerRoute(req("jordan", { question: CRISIS }))).json();
    expect(advocate.traceId).toMatch(/^tr_/);
  });

  it("answers the member abstention copy for an unanswerable question", async () => {
    fakeAi.respond("Prompt router.v1", () => ({ kb: "none" }));
    const body = await (await answerRoute(req("alex", { question: "Can you change my primary care doctor's office hours?" }))).json();
    expect(body).toMatchObject({ kind: "abstained", text: ABSTAIN_COPY.member.en, sources: [] });
  });

  it("refuses roles without a channel with an audited 403", async () => {
    const res = await answerRoute(req("priya", { question: "How do I refill?" }));
    expect(res.status).toBe(403);
    const events = await store.list<AuditEvent>(ws(current.wsId).audit());
    expect(events.some((e) => e.action === "denied" && e.actorId === "priya")).toBe(true);
  });

  it("lets visitors ask in the shared showcase, which is read only for every other action", async () => {
    current.showcase = true;
    const res = await answerRoute(req("sam", { question: CRISIS }));
    expect(res.status).toBe(200);
  });

  it("rejects another site's origin, a missing session and an invalid body", async () => {
    expect((await answerRoute(req("sam", { question: CRISIS }, { origin: "https://elsewhere.example" }))).status).toBe(403);
    const anonymous = new NextRequest("http://localhost/api/internal/answer", { method: "POST", body: JSON.stringify({ question: CRISIS }) });
    expect((await answerRoute(anonymous)).status).toBe(401);
    expect((await answerRoute(req("sam", { question: 42 }))).status).toBe(400);
    expect((await answerRoute(req("sam", { question: "   " }))).status).toBe(400);
  });

  it("refuses a body larger than about 128 KB before reading it", async () => {
    const big = "x".repeat(130 * 1024);
    const body = { question: "Hi", history: [{ role: "user", text: big }] };
    const declared = await answerRoute(req("sam", body, { "content-length": String(JSON.stringify(body).length) }));
    expect(declared.status).toBe(413);
    expect(await declared.json()).toEqual({ error: ANSWER_COPY.tooLong });
    // Without a declared length the body is still cut off once it passes the limit.
    const undeclared = await answerRoute(req("sam", body));
    expect(undeclared.status).toBe(413);
  });

  it("limits by the last forwarded address, which the platform appends", async () => {
    // A client cannot dodge the per address limit by changing the first entry. The clock is held still, so a
    // slow run (other tests in parallel) cannot refill the bucket mid test.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    for (let i = 0; i < 60; i++) {
      if (i % 20 === 0) current.wsId = await fresh();
      const r = await answerRoute(req("sam", { question: CRISIS }, { "x-forwarded-for": `10.0.0.${i}, 203.0.113.9` }));
      expect(r.status).toBe(200);
    }
    current.wsId = await fresh();
    const blocked = await answerRoute(req("sam", { question: CRISIS }, { "x-forwarded-for": "10.9.9.9, 203.0.113.9" }));
    expect(blocked.status).toBe(429);
  });

  it("returns 429 with the calm cap copy when the daily AI cap is reached", async () => {
    vi.spyOn(fakeAi, "generate").mockRejectedValue(new AiCapError("workspace", 600));
    const res = await answerRoute(req("alex", { question: "How much will my prescription cost?" }));
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ kind: "error", text: ANSWER_COPY.aiCap.en });
  });

  it("limits a workspace to 30 answers a minute", async () => {
    for (let i = 0; i < 30; i++) expect((await answerRoute(req("sam", { question: CRISIS }))).status).toBe(200);
    const res = await answerRoute(req("sam", { question: CRISIS }));
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toMatch(/^\d+$/);
    expect(await res.json()).toEqual({ error: CHANNEL_COPY.rateLimited });
  });
});

describe("scripted fake AI route", () => {
  const rules = [{ match: ["Prompt router.v1"], response: { kb: "none" } }];

  it("scripts the caller's own workspace and lowers its retrieval minimum", async () => {
    vi.stubEnv("NODE_ENV", "test");
    const res = await fakeAiRoute(req("sam", { rules, retrievalMin: 0.15 }));
    expect(res.status).toBe(200);
    expect(scriptedResponse({ system: "Prompt router.v1", user: "", wsId: current.wsId })).toEqual({ kb: "none" });
    expect((await store.get<Partial<Thresholds>>(ws(current.wsId).thresholds()))?.retrievalMin).toBe(0.15);
  });

  it("does not exist without the browser test flag, in a production build or with live AI", async () => {
    vi.stubEnv("E2E_FAKE_SCRIPTS", "");
    vi.stubEnv("NODE_ENV", "test");
    expect((await fakeAiRoute(req("sam", { rules }))).status).toBe(404);
    vi.stubEnv("E2E_FAKE_SCRIPTS", "1");
    vi.stubEnv("NODE_ENV", "production");
    expect((await fakeAiRoute(req("sam", { rules }))).status).toBe(404);
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("AI", "live");
    expect((await fakeAiRoute(req("sam", { rules }))).status).toBe(404);
  });

  it("refuses the showcase and invalid rules", async () => {
    vi.stubEnv("NODE_ENV", "test");
    expect((await fakeAiRoute(req("sam", { rules: [{ match: [], response: {} }] }))).status).toBe(400);
    current.showcase = true;
    const res = await fakeAiRoute(req("sam", { rules }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: INGEST_COPY.showcase });
  });
});
