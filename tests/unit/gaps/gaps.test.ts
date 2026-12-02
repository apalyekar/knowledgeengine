import { NextRequest } from "next/server";
import { fakeAi, type GenerateRequest } from "@/lib/ai/fakeAi";
import { answer, type AnswerRequest } from "@/lib/answer/answer";
import { decidingStepIndex } from "@/lib/answer/channelView";
import { SESSION_COOKIE, signSession } from "@/lib/auth/session";
import { checkRunId } from "@/lib/checks";
import { getMemoryStore } from "@/lib/db/memoryStore";
import { ws } from "@/lib/db/paths";
import type { AuditEvent, CheckRun, Gap, Trace, Unit, UnitVersion } from "@/lib/domain/schemas";
import { GAP_MIN_COSINE, draftFromGap, isGapOutcome, listGaps, recordGap, unsupportedFigures } from "@/lib/gaps/gaps";
import { decide } from "@/lib/governance/reviews";
import { submitUnit } from "@/lib/governance/workflow";
import { GAP_COPY, GAP_TRACE } from "@/lib/copy/gaps";
import { TRANSLATE_PROMPT_VERSION } from "@/lib/prompts/translate";
import { DEFAULT_CHANNELS } from "@/lib/prompts/channel";
import { GAP_DRAFT_PROMPT_VERSION } from "@/lib/prompts/gapDraft";
import { RISK_PROMPT_VERSION } from "@/lib/prompts/risk";
import { invalidateRetrievalCache } from "@/lib/retrieval/retrieve";
import { seedWorkspace } from "@/lib/workspace/seed";

const current = vi.hoisted(() => ({ wsId: "", showcase: false }));
vi.mock("@/lib/workspace/current", () => ({
  getCurrentWorkspace: async () => ({ wsId: current.wsId, created: false, showcase: current.showcase }),
}));

import { POST as draftRoute } from "@/app/api/internal/gaps/[id]/draft/route";

const SECRET = "gaps route secret";
const store = getMemoryStore();
const DIM = 768;
const TIERS = "u_rx-pricing_v1_1_en";
const PRIYA = { personaId: "priya", role: "author" } as const;
let n = 0;

async function fresh(): Promise<string> {
  vi.stubEnv("STORE", "memory");
  vi.stubEnv("AI", "fake");
  vi.stubEnv("SESSION_SECRET", SECRET);
  fakeAi.reset();
  const wsId = `w-gaps-${++n}-${Date.now()}`;
  await seedWorkspace(wsId, "published");
  // These tests start from an empty gaps queue: the seed's sample gaps are removed.
  for (const g of await store.list<Gap>(ws(wsId).gaps())) await store.delete(ws(wsId).gap(g.id));
  // The fake ranker scores lower than the live one, as in the answer tests.
  await store.set(ws(wsId).thresholds(), { retrievalMin: 0.15 });
  current.wsId = wsId;
  current.showcase = false;
  return wsId;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const ask = (wsId: string, question: string, extra: Partial<AnswerRequest> = {}) =>
  answer({ question, channel: "advocate", kb: "pharmacy", ...extra }, { wsId, personaId: "sam", channelConfig: DEFAULT_CHANNELS.advocate });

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

/** A unit vector along `axis`, tilted toward `other` so the two have the given cosine. */
function vec(axis: number, other?: number, cosine = 1): number[] {
  const v = new Array<number>(DIM).fill(0);
  v[axis] = cosine;
  if (other !== undefined) v[other] = Math.sqrt(1 - cosine * cosine);
  return v;
}

const gaps = (wsId: string) => store.list<Gap>(ws(wsId).gaps());
const isDraftCall = (r: GenerateRequest) => r.system.includes(`Prompt ${GAP_DRAFT_PROMPT_VERSION}`);

// Two long questions that differ by one word: the fake embedding (hashed words) puts them above 0.9.
const ZEBRA_A = "how does the zebrafish voucher program work for members who use the mail order service";
const ZEBRA_B = "how does the zebrafish voucher program work for members who use the mail delivery service";

describe("recordGap", () => {
  it("groups paraphrases into one gap with count 2 and keeps both traces", async () => {
    const wsId = await fresh();
    await recordGap(wsId, { questionScrubbed: "Does my plan cover hearing aids?", kb: "pharmacy", traceId: "tr_a", embedding: vec(1) });
    await recordGap(wsId, { questionScrubbed: "Are hearing aids covered by my plan?", kb: "pharmacy", traceId: "tr_b", embedding: vec(1, 2, 0.95) });
    const all = await gaps(wsId);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ questionScrubbed: "Does my plan cover hearing aids?", kb: "pharmacy", language: "en", count: 2, traceIds: ["tr_a", "tr_b"] });
    expect(all[0].lastSeen >= all[0].firstSeen).toBe(true);
  });

  it("starts a new gap below the cosine threshold, in another knowledge base or in another language", async () => {
    const wsId = await fresh();
    await recordGap(wsId, { questionScrubbed: "q1", kb: "pharmacy", traceId: "tr_1", embedding: vec(1) });
    await recordGap(wsId, { questionScrubbed: "q2", kb: "pharmacy", traceId: "tr_2", embedding: vec(1, 2, GAP_MIN_COSINE - 0.05) });
    await recordGap(wsId, { questionScrubbed: "q3", kb: "member_services", traceId: "tr_3", embedding: vec(1) });
    await recordGap(wsId, { questionScrubbed: "q4", kb: "pharmacy", traceId: "tr_4", embedding: vec(1), language: "es" });
    expect((await gaps(wsId)).map((g) => g.count)).toEqual([1, 1, 1, 1]);
  });

  it("ignores a repeat of the same trace", async () => {
    const wsId = await fresh();
    await recordGap(wsId, { questionScrubbed: "q", kb: "pharmacy", traceId: "tr_same", embedding: vec(3) });
    await recordGap(wsId, { questionScrubbed: "q", kb: "pharmacy", traceId: "tr_same", embedding: vec(3) });
    expect((await gaps(wsId))[0]).toMatchObject({ count: 1, traceIds: ["tr_same"] });
  });

  it("counts only R0 and R1 declines for lack of an approved answer", () => {
    expect(isGapOutcome("R1", "no_match")).toBe(true);
    expect(isGapOutcome("R0", "insufficient_support")).toBe(true);
    for (const reason of ["out_of_scope", "medical_advice", "blocked", "ai_cap", "error"]) expect(isGapOutcome("R1", reason)).toBe(false);
    for (const tier of ["R2", "R3", "R4"] as const) expect(isGapOutcome(tier, "no_match")).toBe(false);
    expect(isGapOutcome(undefined, "no_match")).toBe(false);
  });
});

describe("answer records gaps (acceptance 22g)", () => {
  it("records an R1 abstention with the scrubbed question and a traced step, reusing the retrieval embedding", async () => {
    const wsId = await fresh();
    classifyAs("R1");
    const embed = vi.spyOn(fakeAi, "embed");
    const r = await ask(wsId, ZEBRA_A);
    expect(r).toMatchObject({ abstained: true, risk: { tier: "R1" } });
    const all = await gaps(wsId);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ questionScrubbed: ZEBRA_A, kb: "pharmacy", count: 1, traceIds: [r.traceId] });
    // One embedding for the whole answer: retrieval's, reused for grouping.
    expect(embed).toHaveBeenCalledTimes(1);
    const trace = (await store.get<Trace>(ws(wsId).trace(r.traceId)))!;
    expect(trace.steps.find((s) => s.name === "gap")).toMatchObject({ status: "ok" });
  });

  it("never writes a gap into the shared showcase", async () => {
    await fresh();
    await seedWorkspace("showcase", "published");
    await store.set(ws("showcase").thresholds(), { retrievalMin: 0.15 });
    classifyAs("R1");
    const before = (await gaps("showcase")).length;
    const r = await ask("showcase", ZEBRA_A);
    expect(r).toMatchObject({ abstained: true, risk: { tier: "R1" } });
    expect(await gaps("showcase")).toHaveLength(before);
    const trace = (await store.get<Trace>(ws("showcase").trace(r.traceId)))!;
    expect(trace.steps.find((s) => s.name === "gap")).toMatchObject({ status: "ok", detail: GAP_TRACE.skippedShowcase });
  });

  it("stores only the scrubbed question", async () => {
    const wsId = await fresh();
    classifyAs("R1");
    const r = await ask(wsId, `${ZEBRA_A} my member id is H1234567890`);
    expect(r.abstained).toBe(true);
    const [gap] = await gaps(wsId);
    expect(gap.questionScrubbed).not.toContain("H1234567890");
    expect(gap.questionScrubbed).toContain("[MEMBER_ID]");
  });

  it("groups two paraphrased R1 questions into one gap with count 2", async () => {
    const wsId = await fresh();
    classifyAs("R1");
    const a = await ask(wsId, ZEBRA_A);
    const b = await ask(wsId, ZEBRA_B);
    const all = await gaps(wsId);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ count: 2, traceIds: [a.traceId, b.traceId] });
  });

  it("never records R2, R3 or R4 questions, or out of scope ones", async () => {
    const wsId = await fresh();
    classifyAs("R2", "member_specific");
    expect((await ask(wsId, ZEBRA_A)).abstained).toBe(true);
    classifyAs("R3", "appeal");
    expect((await ask(wsId, `I want to appeal, ${ZEBRA_A}`)).risk).toMatchObject({ tier: "R3" });
    classifyAs("R4", "safety");
    expect((await ask(wsId, ZEBRA_B)).risk).toMatchObject({ tier: "R4" });
    expect((await ask(wsId, "I want to kill myself")).risk).toMatchObject({ tier: "R4" });
    classifyAs("R1");
    fakeAi.respond("Prompt router.v1", () => ({ kb: "none" }));
    expect(await ask(wsId, "Can you change my doctor's office hours?", { kb: undefined })).toMatchObject({ abstainReason: "out_of_scope" });
    expect(await gaps(wsId)).toHaveLength(0);
  });

  it("keeps the answer when the gap cannot be saved, and the failure never decides the outcome", async () => {
    const wsId = await fresh();
    classifyAs("R1");
    const original = store.findNearest.bind(store);
    vi.spyOn(store, "findNearest").mockImplementation(async (col, ...rest) => {
      if (col.endsWith("/gaps")) throw new Error("store down");
      return original(col, ...rest);
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await ask(wsId, ZEBRA_A);
    expect(r).toMatchObject({ abstained: true, citations: [] });
    expect(r.error).toBeUndefined();
    const trace = (await store.get<Trace>(ws(wsId).trace(r.traceId)))!;
    expect(trace.steps.find((s) => s.name === "gap")).toMatchObject({ status: "error" });
    expect(trace.steps[decidingStepIndex(trace)].name).not.toBe("gap");
  });
});

const PRICE_Q = "What does a generic drug cost on tier 2 with a mail order pharmacy?";

async function gapFor(wsId: string, question = PRICE_Q): Promise<string> {
  await recordGap(wsId, { questionScrubbed: question, kb: "pharmacy", traceId: `tr_${"a".repeat(24)}` });
  return (await gaps(wsId))[0].id;
}

/** The model drafts from the tiers article, with words and figures copied from it. */
function draftsFromTiers(over: Record<string, unknown> = {}) {
  fakeAi.respond(isDraftCall, () => ({
    supported: true,
    reason: "",
    title: "Generic drug copay",
    summary: "What a member pays for a generic drug.",
    regulatedClass: "none",
    rationale: "Covers the tier 2 generic copay from the drug tiers article.",
    confidence: 0.8,
    usedUnitIds: [TIERS],
    draft: { type: "article", sections: [{ heading: "Generic drugs", text: "Tier 2 covers generic drugs with a 10 dollar copay for a 30 day supply." }] },
    ...over,
  }));
}

describe("draftFromGap (acceptance 22g)", () => {
  it("creates a draft from the closest approved sources, runs checks, links it and enters the normal review path", async () => {
    const wsId = await fresh();
    const gapId = await gapFor(wsId);
    draftsFromTiers();
    const { unit, created, kind } = await draftFromGap(wsId, PRIYA, gapId);
    expect(created).toBe(true);
    expect(kind).toBe("answer");
    expect(unit).toMatchObject({ status: "draft", origin: "ai_extracted", type: "article", kb: "pharmacy", language: "en", retrievable: false, published: null, ownerId: "priya" });
    expect(unit.sourceRefs.map((r) => r.sourceId)).toContain("rx-pricing");

    // Sources are fenced as data in the prompt.
    const call = fakeAi.calls.find(isDraftCall)!;
    expect(call.user).toContain("<units>");
    expect(call.user).toContain("<document>");
    expect(call.user).toContain(`id="${TIERS}"`);

    const stored = (await store.get<Unit>(ws(wsId).unit(unit.id)))!;
    expect(stored).not.toHaveProperty("id");
    expect((await store.get<Gap>(ws(wsId).gap(gapId)))!).toMatchObject({ draftUnitId: unit.id, draftKind: "answer", drafting: null });
    expect(await store.get<CheckRun>(ws(wsId).check(checkRunId(unit.id, 1)))).toMatchObject({ targetId: unit.id, version: 1 });
    expect(await store.get<UnitVersion>(ws(wsId).unitVersion(unit.id, 1))).toMatchObject({ createdBy: "priya", origin: "ai_extracted" });
    const events = await store.list<AuditEvent>(ws(wsId).audit());
    expect(events.find((e) => e.action === "gap_drafted")).toMatchObject({ actorId: "priya", targetId: unit.id });

    const [view] = await listGaps(wsId);
    expect(view.draft).toMatchObject({ id: unit.id, status: "draft" });
    expect(view).not.toHaveProperty("embedding");

    const submitted = await submitUnit(wsId, unit.id, PRIYA);
    expect(submitted.status).toBe("in_review");
  });

  it("returns the existing draft on a second click without drafting again", async () => {
    const wsId = await fresh();
    const gapId = await gapFor(wsId);
    draftsFromTiers();
    const first = await draftFromGap(wsId, PRIYA, gapId);
    const calls = fakeAi.calls.filter(isDraftCall).length;
    const second = await draftFromGap(wsId, { personaId: "marcus", role: "reviewer" }, gapId);
    expect(second).toMatchObject({ created: false, kind: "answer" });
    expect(second.unit.id).toBe(first.unit.id);
    expect(fakeAi.calls.filter(isDraftCall)).toHaveLength(calls);
  });

  it("saves a plain note, not invented content, when no source supports an answer; the note cannot be submitted", async () => {
    const wsId = await fresh();
    const gapId = await gapFor(wsId);
    draftsFromTiers({ supported: false, reason: "The approved units do not cover mail order prices." });
    const { unit, kind } = await draftFromGap(wsId, PRIYA, gapId);
    expect(kind).toBe("note");
    expect(unit.sourceRefs).toEqual([]);
    expect(unit.status).toBe("draft");
    expect(JSON.stringify(unit.body)).toContain("The approved units do not cover mail order prices.");
    expect(JSON.stringify(unit.body)).not.toContain("10 dollar");
    const run = (await store.get<CheckRun>(ws(wsId).check(checkRunId(unit.id, 1))))!;
    expect(run.results.find((r) => r.check === "sourceOfRecord")!.status).toBe("fail");
    await expect(submitUnit(wsId, unit.id, PRIYA)).rejects.toMatchObject({ status: 409 });
  });

  it("keeps no draft that names a figure missing from the sources", async () => {
    const wsId = await fresh();
    const gapId = await gapFor(wsId);
    draftsFromTiers({ draft: { type: "article", sections: [{ heading: "Generic drugs", text: "Mail order generic drugs cost 7 dollars." }] } });
    const { unit, kind } = await draftFromGap(wsId, PRIYA, gapId);
    expect(kind).toBe("note");
    expect(JSON.stringify(unit.body)).not.toContain("7 dollars");
  });

  it("saves a note without a model call when no published unit is close", async () => {
    const wsId = await fresh();
    for (const u of await store.list<Unit>(ws(wsId).units())) await store.update(ws(wsId).unit(u.id), { retrievable: false });
    invalidateRetrievalCache(wsId);
    const gapId = await gapFor(wsId);
    const { kind } = await draftFromGap(wsId, PRIYA, gapId);
    expect(kind).toBe("note");
    expect(fakeAi.calls.filter(isDraftCall)).toHaveLength(0);
  });

  it("refuses roles without the draft permission with an audited 403", async () => {
    const wsId = await fresh();
    const gapId = await gapFor(wsId);
    await expect(draftFromGap(wsId, { personaId: "sam", role: "advocate" }, gapId)).rejects.toMatchObject({ status: 403 });
    const events = await store.list<AuditEvent>(ws(wsId).audit());
    expect(events.some((e) => e.action === "denied" && e.actorId === "sam")).toBe(true);
  });

  it("finds figures that are not in the material", () => {
    expect(unsupportedFigures("Tier 2 costs 10 dollars, call 1,800 now", "Tier 2: 10 dollars. Call 1800.")).toEqual([]);
    expect(unsupportedFigures("It costs 12.50", "It costs 10")).toEqual(["12.50"]);
  });
});

function req(personaId: string, gapId: string): NextRequest {
  return new NextRequest(`http://localhost/api/internal/gaps/${gapId}/draft`, {
    method: "POST",
    headers: { cookie: `${SESSION_COOKIE}=${signSession(personaId, SECRET)}`, host: "localhost", "content-type": "application/json" },
    body: "{}",
  });
}
const call = (personaId: string, gapId: string) => draftRoute(req(personaId, gapId), { params: Promise.resolve({ id: gapId }) });

describe("POST /api/internal/gaps/[id]/draft", () => {
  it("lets the Author draft (201) and a repeat returns the same draft (200)", async () => {
    const wsId = await fresh();
    const gapId = await gapFor(wsId);
    draftsFromTiers();
    const first = await call("priya", gapId);
    expect(first.status).toBe(201);
    const body = (await first.json()) as { unitId: string; created: boolean };
    expect(body).toMatchObject({ created: true, kind: "answer", status: "draft" });
    const again = await call("jordan", gapId);
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ unitId: body.unitId, created: false });
  });

  it("refuses the Advocate with 403", async () => {
    const wsId = await fresh();
    const gapId = await gapFor(wsId);
    const res = await call("sam", gapId);
    expect(res.status).toBe(403);
    expect(await gaps(wsId)).toEqual([expect.not.objectContaining({ draftUnitId: expect.anything() })]);
  });

  it("refuses the shared showcase with the plain message", async () => {
    const wsId = await fresh();
    const gapId = await gapFor(wsId);
    current.showcase = true;
    const res = await call("priya", gapId);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Editing is turned off in the shared demo." });
  });

  it("answers 404 for an unknown question", async () => {
    await fresh();
    const res = await call("priya", "gap_00000000000000000000");
    expect(res.status).toBe(404);
  });
});

// Fix round 1: declines caused by a failed step never become gaps.
const PRICING = "How much will my prescription cost?";
const DISCLAIMER = "u_rx-pricing_v1_0_en";
const offered = (r: GenerateRequest) => [...r.user.matchAll(/ref="([^"@]+)@(\d+)"/g)].map((m) => ({ unitId: m[1], version: Number(m[2]) }));
function answerFromTiers() {
  fakeAi.respond(
    (r) => r.system.includes("Prompt core.v1"),
    (req) => {
      const unitRef = offered(req).find((u) => u.unitId === TIERS);
      return {
        abstain: !unitRef,
        abstainReason: unitRef ? "none" : "no_match",
        answer: unitRef ? "Tier 2 covers generic drugs with a 10 dollar copay." : "",
        citations: unitRef ? [{ ...unitRef, quote: "Tier 2 covers generic drugs with a 10 dollar copay." }] : [],
        scriptIds: [],
        taskId: "",
      };
    },
  );
}
const gapStep = async (wsId: string, traceId: string) => (await store.get<Trace>(ws(wsId).trace(traceId)))!.steps.find((s) => s.name === "gap");

describe("failures are not knowledge gaps (fix round 1)", () => {
  it("does not record when the grounding check throws, and keeps the user facing reason", async () => {
    const wsId = await fresh();
    classifyAs("R1");
    answerFromTiers();
    vi.spyOn(fakeAi, "checkGrounding").mockRejectedValue(new Error("upstream down"));
    const r = await ask(wsId, PRICING);
    expect(r).toMatchObject({ abstained: true, abstainReason: "insufficient_support" });
    expect(await gaps(wsId)).toHaveLength(0);
    expect(await gapStep(wsId, r.traceId)).toMatchObject({ status: "ok", detail: GAP_TRACE.skippedFailure });
  });

  it("does not record when a required disclaimer fails its hash check", async () => {
    const wsId = await fresh();
    const u = (await store.get<Unit>(ws(wsId).unit(DISCLAIMER)))!;
    const body = u.published!.body;
    if (body.type !== "script") throw new Error("not a script");
    await store.update(ws(wsId).unit(DISCLAIMER), {
      published: { ...u.published!, body: { ...body, lines: body.lines.map((l, i) => (i === 0 ? { ...l, text: `${l.text} Changed.` } : l)) } },
    });
    invalidateRetrievalCache(wsId);
    classifyAs("R1");
    answerFromTiers();
    const r = await ask(wsId, PRICING);
    expect(r).toMatchObject({ abstained: true, abstainReason: "insufficient_support" });
    expect(await gaps(wsId)).toHaveLength(0);
  });

  it("does not record when ranking is down and retrieval reports no match", async () => {
    const wsId = await fresh();
    classifyAs("R1");
    vi.spyOn(fakeAi, "rank").mockRejectedValue(new Error("upstream down"));
    const r = await ask(wsId, ZEBRA_A);
    expect(r).toMatchObject({ abstained: true, abstainReason: "no_match" });
    expect(await gaps(wsId)).toHaveLength(0);
  });

  it("says the question may still be saved when the write is slow, and it does land", async () => {
    const wsId = await fresh();
    classifyAs("R1");
    const original = store.findNearest.bind(store);
    vi.spyOn(store, "findNearest").mockImplementation(async (col, ...rest) => {
      if (col.endsWith("/gaps")) await new Promise((r) => setTimeout(r, 2300));
      return original(col, ...rest);
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await ask(wsId, ZEBRA_A);
    expect(r.abstained).toBe(true);
    expect(await gapStep(wsId, r.traceId)).toMatchObject({ status: "error", detail: GAP_TRACE.slow });
    await new Promise((res) => setTimeout(res, 600));
    expect(await gaps(wsId)).toHaveLength(1);
  }, 10_000);
});

describe("redrafting and the Spanish draft (fix round 1)", () => {
  it("allows a new draft after the linked draft is rejected, with new ids", async () => {
    const wsId = await fresh();
    const gapId = await gapFor(wsId);
    draftsFromTiers();
    const first = await draftFromGap(wsId, PRIYA, gapId);
    await submitUnit(wsId, first.unit.id, PRIYA);
    await decide(wsId, first.unit.id, { personaId: "marcus", role: "reviewer" }, { decision: "rejected", comment: "Not needed." });
    const [view] = await listGaps(wsId);
    expect(view.draftClosed).toBe(true);
    const second = await draftFromGap(wsId, PRIYA, gapId);
    expect(second.created).toBe(true);
    expect(second.unit.id).not.toBe(first.unit.id);
    expect((await store.get<Gap>(ws(wsId).gap(gapId)))!.draftUnitId).toBe(second.unit.id);
    expect(await store.get<Unit>(ws(wsId).unit(first.unit.id))).not.toBeNull();
    // The new draft is open again, so a further click returns it.
    expect(await draftFromGap(wsId, PRIYA, gapId)).toMatchObject({ created: false, unit: { id: second.unit.id } });
  });

  it("allows a new draft after the linked draft is retired", async () => {
    const wsId = await fresh();
    const gapId = await gapFor(wsId);
    draftsFromTiers();
    const first = await draftFromGap(wsId, PRIYA, gapId);
    await store.update(ws(wsId).unit(first.unit.id), { status: "retired" });
    const second = await draftFromGap(wsId, PRIYA, gapId);
    expect(second).toMatchObject({ created: true });
    expect(second.unit.id).not.toBe(first.unit.id);
  });

  it("keeps a Spanish draft whose figures match and drops one that changes a figure", async () => {
    const spanish = (text: string) => () => ({ title: "Copago de genéricos", summary: "Lo que paga un miembro.", sections: [{ heading: "Genéricos", text }] });
    const isTranslate = (r: GenerateRequest) => r.system.includes(`Prompt ${TRANSLATE_PROMPT_VERSION}`);

    let wsId = await fresh();
    let gapId = await gapFor(wsId);
    draftsFromTiers();
    fakeAi.respond(isTranslate, spanish("El nivel 2 cubre genéricos con un copago de 10 dólares por 30 días."));
    await draftFromGap(wsId, PRIYA, gapId);
    expect(await store.get<Unit>(ws(wsId).unit(`u_${gapId}_es`))).toMatchObject({ language: "es", origin: "ai_translated" });

    wsId = await fresh();
    gapId = await gapFor(wsId);
    draftsFromTiers();
    fakeAi.respond(isTranslate, spanish("El nivel 2 cubre genéricos con un copago de 15 dólares por 30 días."));
    const { unit } = await draftFromGap(wsId, PRIYA, gapId);
    expect(unit.language).toBe("en");
    expect(await store.get<Unit>(ws(wsId).unit(`u_${gapId}_es`))).toBeNull();
  });
});

describe("a redraft replaces a rejected draft (fix round 2)", () => {
  it("retires the rejected draft and its Spanish variant with an audited reason, and the redraft passes the duplicate check", async () => {
    const wsId = await fresh();
    const gapId = await gapFor(wsId);
    draftsFromTiers();
    fakeAi.respond(
      (r) => r.system.includes(`Prompt ${TRANSLATE_PROMPT_VERSION}`),
      () => ({ title: "Copago de genéricos", summary: "Lo que paga un miembro.", sections: [{ heading: "Genéricos", text: "El nivel 2 cubre genéricos con un copago de 10 dólares por 30 días." }] }),
    );
    const first = await draftFromGap(wsId, PRIYA, gapId);
    const firstEs = `u_${gapId}_es`;
    expect(await store.get<Unit>(ws(wsId).unit(firstEs))).not.toBeNull();
    await submitUnit(wsId, first.unit.id, PRIYA);
    await decide(wsId, first.unit.id, { personaId: "marcus", role: "reviewer" }, { decision: "rejected", comment: "Start again." });

    const second = await draftFromGap(wsId, PRIYA, gapId);
    expect(second.created).toBe(true);
    for (const id of [first.unit.id, firstEs]) {
      expect(await store.get<Unit>(ws(wsId).unit(id))).toMatchObject({ status: "retired", retrievable: false });
    }
    const events = (await store.list<AuditEvent>(ws(wsId).audit())).filter((e) => e.action === "gap_draft_replaced");
    expect(events.map((e) => e.targetId).sort()).toEqual([first.unit.id, firstEs].sort());
    expect(events[0].after).toMatchObject({ status: "retired", gapId, replacedBy: second.unit.id, reason: GAP_COPY.replacedReason });

    // Same wording as the rejected draft, yet the duplicate check passes because that draft is retired.
    const run = (await store.get<CheckRun>(ws(wsId).check(checkRunId(second.unit.id, 1))))!;
    expect(run.results.find((r) => r.check === "duplicates")!.status).toBe("pass");
    await expect(submitUnit(wsId, second.unit.id, PRIYA)).resolves.toMatchObject({ status: "in_review" });
  });
});
