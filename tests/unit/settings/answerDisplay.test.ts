import { NextRequest } from "next/server";
import { fakeAi } from "@/lib/ai/fakeAi";
import { SESSION_COOKIE, signSession } from "@/lib/auth/session";
import { INGEST_COPY } from "@/lib/copy/ingest";
import { PLATFORM_COPY } from "@/lib/copy/platform";
import { getMemoryStore } from "@/lib/db/memoryStore";
import { ws } from "@/lib/db/paths";
import type { AuditEvent } from "@/lib/domain/schemas";
import { RISK_PROMPT_VERSION } from "@/lib/prompts/risk";
import { DEFAULT_ANSWER_DISPLAY, normalizeAnswerDisplay } from "@/lib/settings/displayRules";
import { getAnswerDisplay, updateAnswerDisplay } from "@/lib/settings/displaySettings";
import { resetRateLimits } from "@/lib/workspace/rateLimit";
import { seedWorkspace } from "@/lib/workspace/seed";

const current = vi.hoisted(() => ({ wsId: "", showcase: false }));
vi.mock("@/lib/workspace/current", () => ({
  getCurrentWorkspace: async () => ({ wsId: current.wsId, created: false, showcase: current.showcase }),
}));

import { POST as answerRoute } from "@/app/api/internal/answer/route";
import { POST as displayRoute } from "@/app/api/internal/settings/answer-display/route";

const store = getMemoryStore();
const SECRET = "answer display secret";
const jordan = { personaId: "jordan", role: "admin" } as const;
const priya = { personaId: "priya", role: "author" } as const;
const C = PLATFORM_COPY.answerDisplay;
const TIERS = "u_rx-pricing_v1_1_en";
const PRICING = "How much will my prescription cost?";
let n = 0;

const auditLog = (wsId: string) => store.list<AuditEvent>(ws(wsId).audit());

function req(url: string, personaId: string, body: unknown): NextRequest {
  return new NextRequest(`http://localhost${url}`, {
    method: "POST",
    headers: { cookie: `${SESSION_COOKIE}=${signSession(personaId, SECRET)}`, host: "localhost", origin: "http://localhost", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.stubEnv("SESSION_SECRET", SECRET);
  vi.stubEnv("STORE", "memory");
  vi.stubEnv("AI", "fake");
  fakeAi.reset();
  resetRateLimits();
  current.showcase = false;
  current.wsId = `w-display-${++n}-${Date.now()}`;
});
afterEach(() => vi.unstubAllEnvs());

describe("answer display settings", () => {
  it("shows member sources by default, and reads a damaged document as the default", async () => {
    expect(await getAnswerDisplay(current.wsId)).toEqual(DEFAULT_ANSWER_DISPLAY);
    expect(normalizeAnswerDisplay({ showMemberSources: "no" }).showMemberSources).toBe(true);
  });

  it("saves a change as the next version and audits it", async () => {
    const saved = await updateAnswerDisplay(current.wsId, jordan, { showMemberSources: false });
    expect(saved).toMatchObject({ showMemberSources: false, version: 2, updatedBy: "jordan" });
    const events = (await auditLog(current.wsId)).filter((e) => e.action === "answer_display_updated");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ before: { version: 1, showMemberSources: true }, after: { version: 2, showMemberSources: false } });
  });

  it("refuses other roles (audited), bodies that are not valid and an unchanged value", async () => {
    await expect(updateAnswerDisplay(current.wsId, priya, { showMemberSources: false })).rejects.toMatchObject({ status: 403 });
    await expect(updateAnswerDisplay(current.wsId, jordan, { showMemberSources: "off" })).rejects.toMatchObject({ status: 400, message: C.invalid });
    await expect(updateAnswerDisplay(current.wsId, jordan, { showMemberSources: true })).rejects.toMatchObject({ status: 400, message: C.noChange });
    expect((await auditLog(current.wsId)).map((e) => e.action)).toEqual(["denied"]);
  });

  it("the route saves for the Admin and refuses the shared demo", async () => {
    expect((await displayRoute(req("/api/internal/settings/answer-display", "jordan", { showMemberSources: false }))).status).toBe(200);
    current.showcase = true;
    current.wsId = "showcase";
    const res = await displayRoute(req("/api/internal/settings/answer-display", "jordan", { showMemberSources: false }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: INGEST_COPY.showcase });
  });

  it("member chat answers hide the source line when off; the advocate response and the trace keep the citation", async () => {
    const wsId = current.wsId;
    await seedWorkspace(wsId, "published");
    await store.set(ws(wsId).thresholds(), { retrievalMin: 0.15 });
    // The seed's sample traces (declined questions in the gaps queue) are not part of this test.
    const seeded = new Set((await store.list(ws(wsId).traces())).map((t) => t.id));
    fakeAi.respond(`Prompt ${RISK_PROMPT_VERSION}`, () => ({
      tier: "R1",
      category: "none",
      confidence: 0.95,
      alternativeTier: "none",
      alternativeCategory: "none",
      expedited: false,
      rationale: "test",
    }));
    fakeAi.respond(
      (r) => r.system.includes("Prompt core.v1"),
      (r) => {
        const m = new RegExp(`ref="${TIERS}@(\\d+)"`).exec(r.user);
        return {
          abstain: !m,
          abstainReason: m ? "none" : "no_match",
          answer: m ? "Tier 2 covers generic drugs with a 10 dollar copay." : "",
          citations: m ? [{ unitId: TIERS, version: Number(m[1]), quote: "" }] : [],
          scriptIds: [],
          taskId: "",
        };
      },
    );
    const member = async () => (await (await answerRoute(req("/api/internal/answer", "alex", { question: PRICING }))).json()) as { kind: string; sources: unknown[] };
    expect((await member()).sources.length).toBeGreaterThan(0);
    await updateAnswerDisplay(wsId, jordan, { showMemberSources: false });
    const hidden = await member();
    expect(hidden.kind).toBe("answer");
    expect(hidden.sources).toEqual([]);
    const advocate = (await (await answerRoute(req("/api/internal/answer", "sam", { question: PRICING }))).json()) as {
      citations: { unitId: string }[];
      traceId: string;
    };
    expect(advocate.citations.map((c) => c.unitId)).toContain(TIERS);
    const traces = await store.list<{ channel: string; units?: string[] }>(ws(wsId).traces());
    expect(traces.filter((t) => t.channel === "member" && !seeded.has(t.id)).every((t) => (t.units ?? []).some((u) => u.startsWith(TIERS)))).toBe(true);
  });
});

describe("a failed display settings read never breaks a member reply", () => {
  it("still renders the crisis script with 988 and 911 when the read throws", async () => {
    const wsId = current.wsId;
    await seedWorkspace(wsId, "published");
    const get = store.get.bind(store);
    vi.spyOn(store, "get").mockImplementation((path: string) =>
      path.endsWith("/settings/answerDisplay") ? Promise.reject(new Error("down")) : get(path),
    );
    const res = await answerRoute(req("/api/internal/answer", "alex", { question: "I don't see the point in going on" }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { kind: string; verbatim: string[][] };
    expect(body.kind).toBe("urgent");
    expect(body.verbatim.flat().join(" ")).toContain("988");
    expect(body.verbatim.flat().join(" ")).toContain("911");
    vi.restoreAllMocks();
  });
});
