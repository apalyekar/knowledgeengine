import { NextRequest } from "next/server";
import { fakeAi, type GenerateRequest } from "@/lib/ai/fakeAi";
import { answer } from "@/lib/answer/answer";
import { SESSION_COOKIE, signSession } from "@/lib/auth/session";
import { getMemoryStore } from "@/lib/db/memoryStore";
import { ws } from "@/lib/db/paths";
import type { AuditEvent, Review, Unit, UnitVersion } from "@/lib/domain/schemas";
import { driftAlertId, simulateDrift } from "@/lib/drift/apply";
import { decide } from "@/lib/governance/reviews";
import { editUnit, publishUnit, submitUnit, type Actor } from "@/lib/governance/workflow";
import { DEFAULT_CHANNELS } from "@/lib/prompts/channel";
import { DRIFT_UPDATE_PROMPT_VERSION } from "@/lib/prompts/driftUpdate";
import { RISK_PROMPT_VERSION } from "@/lib/prompts/risk";
import { TRANSLATE_PROMPT_VERSION } from "@/lib/prompts/translate";
import { invalidateRetrievalCache } from "@/lib/retrieval/retrieve";
import { endOfBusinessDay } from "@/lib/settings/businessDate";
import { seedWorkspace } from "@/lib/workspace/seed";

const current = vi.hoisted(() => ({ wsId: "" }));
vi.mock("@/lib/workspace/current", () => ({
  getCurrentWorkspace: async () => ({ wsId: current.wsId, created: false, showcase: false }),
}));

import { POST as publishRoute } from "@/app/api/internal/units/[id]/publish/route";

/** Fix round 1: human work is kept, stale clears only when the change is reflected, and expired units renew. */

const store = getMemoryStore();
const SECRET = "drift serving secret";
const priya: Actor = { personaId: "priya", role: "author" };
const marcus: Actor = { personaId: "marcus", role: "reviewer" };
const dana: Actor = { personaId: "dana", role: "legal" };
const lena: Actor = { personaId: "lena", role: "clinical" };

const SOURCE = "rx-pricing";
const TIERS = "u_rx-pricing_v1_1_en";
const TIERS_ES = "u_rx-pricing_v1_1_es";
const PHARMACY = "u_rx-pricing_v1_2_en";
const SUBSTITUTION = "u_rx-pricing_v1_3_en";
const PRICING = "How much will my prescription cost?";
const TIER_TEXT_V2 =
  "Copay amounts for a 30 day supply at a preferred network pharmacy are: Tier 1 covers preferred generic drugs with a 0 dollar copay. Tier 2 covers generic drugs with a 15 dollar copay. Tier 3 covers preferred brand drugs with a 45 dollar copay. Tier 4 covers non preferred drugs with 33 percent coinsurance.";
const NEW_DISCLAIMER =
  "Prices quoted are estimates from your plan's drug list and can change during the year. What you pay depends on your coverage stage and the pharmacy you choose.";

let n = 0;
const getUnit = async (wsId: string, id: string) => (await store.get<Unit>(ws(wsId).unit(id)))!;
const isDrift = (r: GenerateRequest) => r.system.includes(`Prompt ${DRIFT_UPDATE_PROMPT_VERSION}`);
const unitJson = (r: GenerateRequest) => JSON.parse(/<document>\n([\s\S]*?)\n<\/document>/.exec(r.user)![1]) as Record<string, unknown>;
const days = (d: number) => new Date(Date.now() + d * 86_400_000);
const auditOf = (wsId: string, action: string) => store.list<AuditEvent>(ws(wsId).audit(), [["action", "==", action]]);

async function fresh(): Promise<string> {
  vi.stubEnv("STORE", "memory");
  vi.stubEnv("AI", "fake");
  vi.stubEnv("SESSION_SECRET", SECRET);
  fakeAi.reset();
  const wsId = `w-drift-serving-${++n}-${Date.now()}`;
  current.wsId = wsId;
  await seedWorkspace(wsId, "published");
  await store.set(ws(wsId).thresholds(), { retrievalMin: 0.15 });
  fakeAi.respond(isDrift, (req) => {
    const u = unitJson(req);
    const base = { title: u.title, summary: u.summary };
    if (u.type === "script") return { ...base, changeSummary: "Disclaimer changed.", lines: [{ id: "l1", text: NEW_DISCLAIMER }] };
    const sections = (u.sections as { heading: string; text: string }[]).map((s) => (s.heading === "Copay by tier" ? { ...s, text: TIER_TEXT_V2 } : s));
    return { ...base, sections, changeSummary: "Tier 2 copay changed from 10 to 15 dollars." };
  });
  fakeAi.respond(`Prompt ${TRANSLATE_PROMPT_VERSION}`, (req) => {
    const u = unitJson(req) as { title: string; summary: string; sections?: { heading: string; text: string }[]; lines?: { id: string; text: string }[] };
    return {
      title: `ES ${u.title}`,
      summary: `ES ${u.summary}`,
      ...(u.sections ? { sections: u.sections.map((s) => ({ heading: `ES ${s.heading}`, text: `ES ${s.text}` })) } : {}),
      ...(u.lines ? { lines: u.lines.map((l) => ({ id: l.id, text: `ES ${l.text}` })) } : {}),
    };
  });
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
    (req) => {
      const m = new RegExp(`ref="${TIERS}@(\\d+)"`).exec(req.user);
      const sentence = /Tier 2 covers generic drugs with a \d+ dollar copay\./.exec(req.user)?.[0] ?? "";
      return {
        abstain: !m,
        abstainReason: m ? "none" : "no_match",
        answer: m ? sentence : "",
        citations: m ? [{ unitId: TIERS, version: Number(m[1]), quote: sentence }] : [],
        scriptIds: [],
        taskId: "",
      };
    },
  );
  return wsId;
}

afterEach(() => vi.unstubAllEnvs());

const askAdvocate = (wsId: string) =>
  answer({ question: PRICING, channel: "advocate" }, { wsId, personaId: "sam", channelConfig: DEFAULT_CHANNELS.advocate });

async function approveAndPublish(wsId: string, unitId: string, opts: { confirmSourceChange?: boolean } = {}) {
  await submitUnit(wsId, unitId, priya);
  await decide(wsId, unitId, marcus, { decision: "approved" });
  const u = await getUnit(wsId, unitId);
  if (u.status !== "approved") await decide(wsId, unitId, dana, { decision: "approved", attestation: true });
  return publishUnit(wsId, unitId, u.type === "script" ? dana : marcus, opts);
}

describe("human work is never replaced by a drift proposal", () => {
  async function inReview(wsId: string) {
    await editUnit(wsId, TIERS, priya, { summary: "Reviewed wording in progress." });
    await submitUnit(wsId, TIERS, priya);
    return getUnit(wsId, TIERS);
  }

  it("a version in review stays in review with its reviews, and the update is a suggestion beside it", async () => {
    const wsId = await fresh();
    const before = await inReview(wsId);
    expect(before.status).toBe("in_review");
    const { alert } = await simulateDrift(wsId, priya, SOURCE);
    expect(await getUnit(wsId, TIERS)).toMatchObject({
      status: "in_review",
      version: before.version,
      summary: "Reviewed wording in progress.",
      servingState: "stale",
    });
    expect(alert.outcomes.find((o) => o.unitId === TIERS)).toMatchObject({ kind: "suggested", reason: "work_in_progress" });
    const reviews = (await store.list<Review>(ws(wsId).reviews())).filter((r) => r.unitId === TIERS && r.version === before.version);
    expect(reviews.length).toBeGreaterThan(0);
  });

  it("a version approved and not yet published is kept, and the update is a suggestion beside it", async () => {
    const wsId = await fresh();
    await inReview(wsId);
    await decide(wsId, TIERS, marcus, { decision: "approved" });
    const before = await getUnit(wsId, TIERS);
    expect(before.status).toBe("approved");
    expect(before.version).toBeGreaterThan(before.published!.version);
    const { alert } = await simulateDrift(wsId, priya, SOURCE);
    expect(await getUnit(wsId, TIERS)).toMatchObject({ status: "approved", version: before.version, servingState: "stale" });
    expect(alert.outcomes.find((o) => o.unitId === TIERS)).toMatchObject({ kind: "suggested", reason: "work_in_progress" });
  });

  it("a Spanish variant is not retranslated from English that got no proposal", async () => {
    const wsId = await fresh();
    await editUnit(wsId, TIERS, priya, { summary: "Pending English edit." });
    const { alert } = await simulateDrift(wsId, priya, SOURCE);
    expect(alert.outcomes.find((o) => o.unitId === TIERS)).toMatchObject({ kind: "suggested" });
    expect(alert.outcomes.find((o) => o.unitId === TIERS_ES)).toMatchObject({ kind: "not_drafted", reason: "no_english" });
    expect(await getUnit(wsId, TIERS_ES)).toMatchObject({ servingState: "stale", version: 1 });
    expect(fakeAi.calls.some((c) => c.system.includes(`Prompt ${TRANSLATE_PROMPT_VERSION}`) && c.user.includes("Pending English edit"))).toBe(false);
  });

  it("an Author edit of an AI proposed update is human authored, the history keeps the origin, and publishing it settles the change", async () => {
    const wsId = await fresh();
    await simulateDrift(wsId, priya, SOURCE);
    expect((await getUnit(wsId, TIERS)).origin).toBe("ai_proposed_update");
    await editUnit(wsId, TIERS, priya, { summary: "Author polished the proposal." });
    expect((await getUnit(wsId, TIERS)).origin).toBe("human_authored");
    expect((await store.get<UnitVersion>(ws(wsId).unitVersion(TIERS, 2)))!.origin).toBe("ai_proposed_update");
    const done = await approveAndPublish(wsId, TIERS);
    expect(done).toMatchObject({ servingState: "live", sourceChange: null });
  });
});

describe("the stale flag clears only when the publish reflects the document change", () => {
  /** Drift lands while the Author has unsubmitted edits, so no proposal version exists. */
  async function staleWithSuggestion() {
    const wsId = await fresh();
    await editUnit(wsId, TIERS, priya, { summary: "Unrelated wording change." });
    await simulateDrift(wsId, priya, SOURCE);
    await submitUnit(wsId, TIERS, priya);
    await decide(wsId, TIERS, marcus, { decision: "approved" });
    return wsId;
  }

  it("publishing an unrelated version keeps the unit stale, and the advocate still sees the warning", async () => {
    const wsId = await staleWithSuggestion();
    const u = await publishUnit(wsId, TIERS, marcus);
    expect(u.published!.version).toBe(2);
    expect(u.servingState).toBe("stale");
    expect(u.sourceChange).toMatchObject({ alertId: driftAlertId(SOURCE, 2) });
    expect((await askAdvocate(wsId)).stale).toBe(true);
    expect(await auditOf(wsId, "source_change_confirmed")).toEqual([]);
  });

  it("the final approver confirms through the publish route, which clears it and is audited", async () => {
    const wsId = await staleWithSuggestion();
    const req = new NextRequest(`http://localhost/api/internal/units/${TIERS}/publish`, {
      method: "POST",
      headers: { cookie: `${SESSION_COOKIE}=${signSession("marcus", SECRET)}`, host: "localhost", "content-type": "application/json" },
      body: JSON.stringify({ confirmSourceChange: true }),
    });
    const res = await publishRoute(req, { params: Promise.resolve({ id: TIERS }) });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ servingState: "live", sourceChange: null });
    const events = await auditOf(wsId, "source_change_confirmed");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ actorId: "marcus", targetId: TIERS });
    expect((await askAdvocate(wsId)).stale).toBe(false);
  });

  it("a confirmation on a unit with no pending change records nothing extra", async () => {
    const wsId = await fresh();
    await editUnit(wsId, SUBSTITUTION, priya, { summary: "Clinical wording." });
    await submitUnit(wsId, SUBSTITUTION, priya);
    await decide(wsId, SUBSTITUTION, marcus, { decision: "approved" });
    await decide(wsId, SUBSTITUTION, lena, { decision: "approved" });
    const u = await publishUnit(wsId, SUBSTITUTION, lena, { confirmSourceChange: true });
    expect(u.servingState).toBe("live");
    expect(await auditOf(wsId, "source_change_confirmed")).toEqual([]);
  });
});

describe("an expired unit can be renewed (lazy expiry)", () => {
  it("the Author sets a new review date and resubmits, and publishing makes it live again", async () => {
    const wsId = await fresh();
    await store.update(ws(wsId).unit(TIERS), { reviewBy: "2020-01-01T00:00:00.000Z" });
    invalidateRetrievalCache(wsId);
    expect((await askAdvocate(wsId)).stale).toBe(true);
    const next = days(90).toISOString().slice(0, 10);
    const edited = await editUnit(wsId, TIERS, priya, { reviewBy: next });
    expect(edited.reviewBy).toBe(endOfBusinessDay(next));
    expect((await auditOf(wsId, "unit_edited")).some((e) => (e.after as { reviewBy?: string }).reviewBy === edited.reviewBy)).toBe(true);
    const done = await approveAndPublish(wsId, TIERS);
    expect(done.servingState).toBe("live");
    expect((await askAdvocate(wsId)).stale).toBe(false);
  });

  it("refuses a review date in the past, too far ahead, not a date, or after the expiry date", async () => {
    const wsId = await fresh();
    await expect(editUnit(wsId, TIERS, priya, { reviewBy: "2020-01-01" })).rejects.toMatchObject({ status: 400 });
    await expect(editUnit(wsId, TIERS, priya, { reviewBy: "2099-01-01" })).rejects.toMatchObject({ status: 400 });
    await expect(editUnit(wsId, TIERS, priya, { reviewBy: "not a date" })).rejects.toMatchObject({ status: 400 });
    await store.update(ws(wsId).unit(TIERS), { expiresAt: days(10).toISOString() });
    await expect(editUnit(wsId, TIERS, priya, { reviewBy: days(20).toISOString().slice(0, 10) })).rejects.toMatchObject({ status: 400 });
  });

  it("publishing while the review date has passed keeps the unit stale", async () => {
    const wsId = await fresh();
    await editUnit(wsId, PHARMACY, priya, { summary: "New wording." });
    await submitUnit(wsId, PHARMACY, priya);
    await decide(wsId, PHARMACY, marcus, { decision: "approved" });
    await store.update(ws(wsId).unit(PHARMACY), { reviewBy: "2020-01-01T00:00:00.000Z" });
    expect((await publishUnit(wsId, PHARMACY, marcus)).servingState).toBe("stale");
  });

  it("seeded review dates are rebased into the future", async () => {
    const wsId = await fresh();
    const units = await store.list<Unit>(ws(wsId).units());
    expect(units.filter((u) => u.published).every((u) => Date.parse(u.reviewBy) > Date.now())).toBe(true);
  });
});

describe("review rules: renewal and expiry go through approval (decision log 2026-12-01)", () => {
  const offlineArticles = {
    periodMonths: { article: 12, task: 12, script: 12 },
    onOverdue: { article: "offline_after_grace", task: "flag", script: "flag" },
    graceDays: 0,
  };
  const cited = async (wsId: string) => (await askAdvocate(wsId)).citations.map((c) => c.unitId);

  it("a renewed date brings an offline unit back only once the new version is published", async () => {
    const wsId = await fresh();
    await store.set(ws(wsId).reviewSettings(), offlineArticles);
    await store.update(ws(wsId).unit(TIERS), { reviewBy: days(-1).toISOString() });
    invalidateRetrievalCache(wsId);
    expect(await cited(wsId)).not.toContain(TIERS);
    const next = days(365).toISOString().slice(0, 10);
    const edited = await editUnit(wsId, TIERS, priya, { reviewBy: next, changeSummary: "Review date renewed." });
    // The published copy keeps the date it was approved with until the renewal is approved and published.
    expect(Date.parse(edited.published!.reviewBy!)).toBeLessThan(Date.now());
    invalidateRetrievalCache(wsId);
    expect(await cited(wsId)).not.toContain(TIERS);
    const done = await approveAndPublish(wsId, TIERS);
    expect(done.published?.reviewBy).toBe(endOfBusinessDay(next));
    expect(done.reviewOffline).toBeNull();
    expect(await cited(wsId)).toContain(TIERS);
  });

  it("an expiry date set by the Author applies at once; clearing it waits for publish", async () => {
    const wsId = await fresh();
    expect(await cited(wsId)).toContain(TIERS);
    // An expiry date must be in the future, so set one and let it pass.
    const soon = days(30).toISOString().slice(0, 10);
    await store.update(ws(wsId).unit(TIERS), { reviewBy: days(10).toISOString() });
    await editUnit(wsId, TIERS, priya, { expiresAt: soon });
    await approveAndPublish(wsId, TIERS);
    expect((await getUnit(wsId, TIERS)).published?.expiresAt).toBe(endOfBusinessDay(soon));
    await store.update(ws(wsId).unit(TIERS), {
      expiresAt: days(-1).toISOString(),
      published: { ...(await getUnit(wsId, TIERS)).published!, expiresAt: days(-1).toISOString() },
    });
    invalidateRetrievalCache(wsId);
    expect(await cited(wsId)).not.toContain(TIERS);
    await editUnit(wsId, TIERS, priya, { expiresAt: null });
    invalidateRetrievalCache(wsId);
    expect(await cited(wsId)).not.toContain(TIERS);
  });

  it("refuses an expiry date in the past, not a date, too far ahead, or before the review date", async () => {
    const wsId = await fresh();
    await expect(editUnit(wsId, TIERS, priya, { expiresAt: "2020-01-01" })).rejects.toMatchObject({ status: 400 });
    await expect(editUnit(wsId, TIERS, priya, { expiresAt: "not a date" })).rejects.toMatchObject({ status: 400 });
    await expect(editUnit(wsId, TIERS, priya, { expiresAt: "2099-01-01" })).rejects.toMatchObject({ status: 400 });
    const reviewBy = (await getUnit(wsId, TIERS)).reviewBy;
    // Two days before, so the end of that calendar day in Central Time is before the review date at any hour.
    const before = new Date(Date.parse(reviewBy) - 2 * 86_400_000).toISOString().slice(0, 10);
    await expect(editUnit(wsId, TIERS, priya, { expiresAt: before })).rejects.toMatchObject({ status: 400 });
  });
});

describe("review and expiry dates are calendar dates, Central Time, shared by language variants (fix round 1)", () => {
  afterEach(() => vi.useRealTimers());

  it("accepts tomorrow late in the Pacific afternoon, and today Central late at night in the Pacific", async () => {
    const wsId = await fresh();
    // A review date before these expiry dates, so only the expiry rule is tested.
    await store.update(ws(wsId).unit(TIERS), { reviewBy: "2026-12-01T12:00:00.000Z" });
    vi.useFakeTimers({ toFake: ["Date"] });
    // 4:30 pm Pacific on 1 December: tomorrow can be chosen (it used to be refused after 4 pm Pacific).
    vi.setSystemTime(new Date("2026-12-02T00:30:00.000Z"));
    const a = await editUnit(wsId, TIERS, priya, { expiresAt: "2026-12-02" });
    expect(a.expiresAt).toBe("2026-12-03T05:59:59.999Z");
    // 11:30 pm Pacific on 1 December is 2 December in Central Time: 2 December is today and accepted, 1 December is past.
    vi.setSystemTime(new Date("2026-12-02T07:30:00.000Z"));
    await expect(editUnit(wsId, TIERS, priya, { expiresAt: "2026-12-01" })).rejects.toMatchObject({ status: 400 });
    expect((await editUnit(wsId, TIERS, priya, { expiresAt: "2026-12-02" })).expiresAt).toBe("2026-12-03T05:59:59.999Z");
  });

  it("stops serving at the end of the chosen day in Central Time, not before", async () => {
    const wsId = await fresh();
    await store.update(ws(wsId).unit(TIERS), { expiresAt: endOfBusinessDay("2026-12-01") });
    await store.update(ws(wsId).unit(TIERS_ES), { expiresAt: endOfBusinessDay("2026-12-01") });
    const { autoOfflineReason } = await import("@/lib/drift/serving");
    const u = await getUnit(wsId, TIERS);
    const rules = { graceDays: 14 as const, onOverdue: { article: "flag" as const, task: "flag" as const, script: "flag" as const } };
    // 9 pm Pacific on 1 December is 11 pm Central: still serving.
    expect(autoOfflineReason(u, rules, false, Date.parse("2026-12-02T05:00:00.000Z"))).toBeNull();
    // Just after midnight Central: stopped.
    expect(autoOfflineReason(u, rules, false, Date.parse("2026-12-02T06:00:00.000Z"))).toBe("expired");
  });

  it("copies a date edit to the language variants, and publishing renews the group", async () => {
    const wsId = await fresh();
    const soon = days(30).toISOString().slice(0, 10);
    await store.update(ws(wsId).unit(TIERS), { reviewBy: days(10).toISOString() });
    await editUnit(wsId, TIERS, priya, { expiresAt: soon });
    expect((await getUnit(wsId, TIERS_ES)).expiresAt).toBe(endOfBusinessDay(soon));
    await approveAndPublish(wsId, TIERS);
    expect((await getUnit(wsId, TIERS_ES)).published?.expiresAt).toBe(endOfBusinessDay(soon));
    const events = await auditOf(wsId, "unit_edited");
    expect(events.some((e) => ((e.after as { datesAlsoOn?: string[] }).datesAlsoOn ?? []).includes(TIERS_ES))).toBe(true);
  });
});
