import { readFileSync } from "node:fs";
import path from "node:path";
import { fakeAi, type GenerateRequest } from "@/lib/ai/fakeAi";
import { answer } from "@/lib/answer/answer";
import { getMemoryStore } from "@/lib/db/memoryStore";
import { ws } from "@/lib/db/paths";
import type { AuditEvent, DriftAlert, Review, Unit, UnitVersion } from "@/lib/domain/schemas";
import { applyDrift, buildDraft, driftAlertId, MAX_DRIFT_GENERATIONS, simulateDrift } from "@/lib/drift/apply";
import { markExpiredStale } from "@/lib/drift/expiry";
import { DRIFT_INGEST_HOOKS, hooksForJob } from "@/lib/drift/hooks";
import { UpstreamError } from "@/lib/ai/errors";
import { decide } from "@/lib/governance/reviews";
import { editUnit, publishUnit, submitUnit, type Actor } from "@/lib/governance/workflow";
import { DEFAULT_CHANNELS } from "@/lib/prompts/channel";
import { DRIFT_UPDATE_PROMPT_VERSION } from "@/lib/prompts/driftUpdate";
import { RISK_PROMPT_VERSION } from "@/lib/prompts/risk";
import { TRANSLATE_PROMPT_VERSION } from "@/lib/prompts/translate";
import { invalidateRetrievalCache } from "@/lib/retrieval/retrieve";
import { seedWorkspace } from "@/lib/workspace/seed";

const store = getMemoryStore();
const priya: Actor = { personaId: "priya", role: "author" };
const jordan: Actor = { personaId: "jordan", role: "admin" };
const marcus: Actor = { personaId: "marcus", role: "reviewer" };
const dana: Actor = { personaId: "dana", role: "legal" };
const sam: Actor = { personaId: "sam", role: "advocate" };

const SOURCE = "rx-pricing";
const TIERS = "u_rx-pricing_v1_1_en";
const TIERS_ES = "u_rx-pricing_v1_1_es";
const PHARMACY = "u_rx-pricing_v1_2_en";
const DISCLAIMER = "u_rx-pricing_v1_0_en";
const DISCLAIMER_ES = "u_rx-pricing_v1_0_es";
const SUBSTITUTION = "u_rx-pricing_v1_3_en";
const PRICING = "How much will my prescription cost?";

const V2 = readFileSync(path.join(process.cwd(), "seed", "sources", "rx-pricing-v2.md"), "utf8");
const NEW_DISCLAIMER =
  "Prices quoted are estimates from your plan's drug list and can change during the year. What you pay depends on your coverage stage and the pharmacy you choose.";
const TIER_TEXT_V2 =
  "Copay amounts for a 30 day supply at a preferred network pharmacy are: Tier 1 covers preferred generic drugs with a 0 dollar copay. Tier 2 covers generic drugs with a 15 dollar copay. Tier 3 covers preferred brand drugs with a 45 dollar copay. Tier 4 covers non preferred drugs with 33 percent coinsurance.";

let n = 0;
const getUnit = async (wsId: string, id: string) => (await store.get<Unit>(ws(wsId).unit(id)))!;
const isDrift = (r: GenerateRequest) => r.system.includes(`Prompt ${DRIFT_UPDATE_PROMPT_VERSION}`);
const unitJson = (r: GenerateRequest) => JSON.parse(/<document>\n([\s\S]*?)\n<\/document>/.exec(r.user)![1]) as Record<string, unknown>;

async function fresh(): Promise<string> {
  process.env.STORE = "memory";
  process.env.AI = "fake";
  fakeAi.reset();
  const wsId = `w-drift-${++n}-${Date.now()}`;
  await seedWorkspace(wsId, "published");
  await store.set(ws(wsId).thresholds(), { retrievalMin: 0.15 });
  scriptModel();
  return wsId;
}

/** What a live model returns: the tier article gets $15, the disclaimer gets the new wording, others unchanged. */
function scriptModel() {
  fakeAi.respond(isDrift, (req) => {
    const u = unitJson(req);
    const base = { title: u.title, summary: u.summary };
    if (u.type === "script") return { ...base, changeSummary: "The disclaimer wording changed.", lines: [{ id: "l1", text: NEW_DISCLAIMER }] };
    const sections = (u.sections as { heading: string; text: string }[]).map((s) =>
      s.heading === "Copay by tier" ? { ...s, text: TIER_TEXT_V2 } : s,
    );
    return { ...base, sections, changeSummary: "Tier 2 copay changed from 10 to 15 dollars." };
  });
  // The translator returns the English text marked as Spanish, in the same shape.
  fakeAi.respond(`Prompt ${TRANSLATE_PROMPT_VERSION}`, (req) => {
    const u = unitJson(req) as { title: string; summary: string; sections?: { heading: string; text: string }[]; lines?: { id: string; text: string }[] };
    return {
      title: `ES ${u.title}`,
      summary: `ES ${u.summary}`,
      ...(u.sections ? { sections: u.sections.map((s) => ({ heading: `ES ${s.heading}`, text: `ES ${s.text}` })) } : {}),
      ...(u.lines ? { lines: u.lines.map((l) => ({ id: l.id, text: `ES ${l.text}` })) } : {}),
    };
  });
}

const isAnswerCall = (r: GenerateRequest) => r.system.includes("Prompt core.v1");
const offered = (r: GenerateRequest) => [...r.user.matchAll(/ref="([^"@]+)@(\d+)"/g)].map((m) => ({ unitId: m[1], version: Number(m[2]) }));

/** The model answers from whatever tier article text it is given, quoting its Tier 2 sentence. */
function answerFromTiers() {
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
    const ref = offered(req).find((u) => u.unitId === TIERS);
    const sentence = /Tier 2 covers generic drugs with a \d+ dollar copay\./.exec(req.user)?.[0] ?? "";
    return {
      abstain: !ref,
      abstainReason: ref ? "none" : "no_match",
      answer: ref ? sentence : "",
      citations: ref ? [{ ...ref, quote: sentence }] : [],
      scriptIds: [],
      taskId: "",
    };
  });
}

const ask = (wsId: string, channel: "advocate" | "member") =>
  answer({ question: PRICING, channel }, { wsId, personaId: channel === "member" ? "alex" : "sam", channelConfig: DEFAULT_CHANNELS[channel] });

async function approveAndPublish(wsId: string, unitId: string) {
  await submitUnit(wsId, unitId, priya);
  await decide(wsId, unitId, marcus, { decision: "approved" });
  const u = await getUnit(wsId, unitId);
  if (u.status !== "approved") await decide(wsId, unitId, dana, { decision: "approved", attestation: true });
  const last = u.type === "script" ? dana : marcus;
  return publishUnit(wsId, unitId, last);
}

describe("simulateDrift on the Rx explainer (acceptance 23 to 25)", () => {
  it("23: marks the tier article and the canonical disclaimer stale, writes an alert and saves proposals as drafts", async () => {
    const wsId = await fresh();
    const { alert, alreadyApplied } = await simulateDrift(wsId, priya, SOURCE);
    expect(alreadyApplied).toBe(false);
    expect(alert.id).toBe(driftAlertId(SOURCE, 2));
    expect(alert).toMatchObject({ sourceId: SOURCE, fromVersion: 1, toVersion: 2, status: "open", phase: "complete", lease: null });

    // The source has version 2, ingested through the same steps, and no new units were extracted from it.
    const source = await store.get<{ currentVersion: number; status: string }>(ws(wsId).source(SOURCE));
    expect(source).toMatchObject({ currentVersion: 2, status: "ready" });
    const all = await store.list<Unit>(ws(wsId).units());
    expect(all.some((u) => u.id.startsWith("u_rx-pricing_v2_"))).toBe(false);

    const v1 = (await store.get<{ sections: { id: string; heading: string }[] }>(ws(wsId).sourceVersion(SOURCE, 1)))!;
    expect(alert.changedSections.map((id) => v1.sections.find((s) => s.id === id)!.heading)).toEqual(["Copay by tier", "Quoting a price"]);

    for (const id of [TIERS, DISCLAIMER, PHARMACY]) {
      const u = await getUnit(wsId, id);
      expect(u.servingState, id).toBe("stale");
      expect(u.published!.version, id).toBe(1);
      expect(u.status, id).toBe("draft");
      expect(u.version, id).toBe(2);
      expect(u.origin, id).toBe("ai_proposed_update");
      const snap = (await store.get<UnitVersion>(ws(wsId).unitVersion(id, 2)))!;
      expect(snap).toMatchObject({ status: "draft", origin: "ai_proposed_update", createdBy: "system:drift" });
      expect(snap.changeSummary).not.toBe("");
    }
    // The tier article's proposal has the new copay; its published copy still has the old one.
    const tiers = await getUnit(wsId, TIERS);
    expect(JSON.stringify(tiers.body)).toContain("15 dollar copay");
    expect(JSON.stringify(tiers.published!.body)).toContain("10 dollar copay");
    // The canonical disclaimer was reached through its own ref (merged refs included) and quotes v2 word for word.
    const disclaimer = await getUnit(wsId, DISCLAIMER);
    expect(disclaimer.body.type === "script" && disclaimer.body.lines.map((l) => l.text)).toEqual([NEW_DISCLAIMER]);
    expect(disclaimer.body.type === "script" && disclaimer.body.approvedTextHash).toBe("");
    expect(V2).toContain(NEW_DISCLAIMER);

    // Units on unchanged sections are untouched.
    const substitution = await getUnit(wsId, SUBSTITUTION);
    expect(substitution).toMatchObject({ servingState: "live", version: 1, status: "approved" });

    // The alert lists every affected unit and what happened; proposals wait for the Author to submit.
    const kinds = Object.fromEntries(alert.outcomes.map((o) => [o.unitId, o.kind]));
    expect(kinds).toMatchObject({
      [TIERS]: "proposed",
      [PHARMACY]: "proposed",
      [DISCLAIMER]: "proposed",
      [TIERS_ES]: "translation_proposed",
      [DISCLAIMER_ES]: "translation_proposed",
    });
    expect(alert.affectedUnitIds).toHaveLength(alert.outcomes.length);
    expect(alert.proposedUnitVersions).toContainEqual({ unitId: TIERS, proposedVersion: 2 });
    expect(alert.aiCalls).toBeGreaterThan(0);
    expect(alert.aiCalls).toBeLessThanOrEqual(2 * MAX_DRIFT_GENERATIONS);
    expect((await store.list<Review>(ws(wsId).reviews())).filter((r) => r.unitId === TIERS && r.version === 2)).toEqual([]);

    // Refs now point at version 2, so the source page still links its sections to units.
    expect(substitution.sourceRefs.every((r) => r.sourceId !== SOURCE || r.sourceVersion === 2)).toBe(true);
    expect((await getUnit(wsId, TIERS)).sourceRefs.every((r) => r.sourceId !== SOURCE || r.sourceVersion === 2)).toBe(true);

    const actions = (await store.list<AuditEvent>(ws(wsId).audit())).map((e) => e.action);
    for (const a of ["drift_applied", "unit_marked_stale", "unit_update_proposed", "ingest_completed"]) expect(actions).toContain(a);
  });

  it("25: Spanish variants with a published copy are stale with a new translation proposal of the English update", async () => {
    const wsId = await fresh();
    await simulateDrift(wsId, priya, SOURCE);
    const es = await getUnit(wsId, TIERS_ES);
    expect(es).toMatchObject({ servingState: "stale", status: "draft", version: 2, origin: "ai_translated" });
    expect(JSON.stringify(es.body)).toContain("ES ");
    expect(JSON.stringify(es.body)).toContain("15 dollar copay");
    expect(JSON.stringify(es.published!.body)).toContain("10 dólares");
  });

  it("24 and 25: while stale, answers cite the published version and say stale; publishing the update sets live and says $15", async () => {
    const wsId = await fresh();
    answerFromTiers();
    await simulateDrift(wsId, priya, SOURCE);

    const advocate = await ask(wsId, "advocate");
    expect(advocate.abstained).toBe(false);
    expect(advocate.citations[0]).toMatchObject({ unitId: TIERS, version: 1 });
    expect(advocate.answer).toContain("10 dollar copay");
    expect(advocate.stale).toBe(true);
    // The member view carries no stale flag at all.
    const member = await ask(wsId, "member");
    expect(member.citations[0]).toMatchObject({ unitId: TIERS, version: 1 });

    // The Author submits the proposal; AI never did.
    const reviewsBefore = await store.list<Review>(ws(wsId).reviews());
    expect(reviewsBefore.some((r) => r.unitId === TIERS && r.version === 2)).toBe(false);
    const published = await approveAndPublish(wsId, TIERS);
    expect(published).toMatchObject({ servingState: "live", version: 2 });
    expect((await getUnit(wsId, TIERS)).published!.version).toBe(2);

    const after = await ask(wsId, "advocate");
    expect(after.citations[0]).toMatchObject({ unitId: TIERS, version: 2 });
    expect(after.answer).toContain("15 dollar copay");
    expect(after.stale).toBe(false);
  });

  it("the canonical disclaimer update goes through Legal and returns to live", async () => {
    const wsId = await fresh();
    await simulateDrift(wsId, priya, SOURCE);
    const done = await approveAndPublish(wsId, DISCLAIMER);
    expect(done.servingState).toBe("live");
    expect(done.published!.body.type === "script" && done.published!.body.lines[0].text).toBe(NEW_DISCLAIMER);
  });

  it("running it twice does not propose twice or change anything", async () => {
    const wsId = await fresh();
    const first = await simulateDrift(wsId, priya, SOURCE);
    const before = await store.list<Unit>(ws(wsId).units());
    const calls = fakeAi.calls.length;
    const second = await simulateDrift(wsId, jordan, SOURCE);
    expect(second.alreadyApplied).toBe(true);
    expect(second.alert.id).toBe(first.alert.id);
    expect(fakeAi.calls.length).toBe(calls);
    const after = await store.list<Unit>(ws(wsId).units());
    expect(after.map((u) => [u.id, u.version, u.servingState])).toEqual(before.map((u) => [u.id, u.version, u.servingState]));
    expect((await store.get<{ currentVersion: number }>(ws(wsId).source(SOURCE)))!.currentVersion).toBe(2);
    // The seed already holds a sample change of another document; this source has exactly one alert.
    expect((await store.list<DriftAlert>(ws(wsId).drift())).filter((a) => a.sourceId === SOURCE)).toHaveLength(1);
    // applyDrift directly on the finished pair is a no op too.
    const again = await applyDrift(wsId, priya, SOURCE, 1, 2);
    expect(again.outcomes).toEqual(first.alert.outcomes);
  });

  it("two concurrent runs apply the update once", async () => {
    const wsId = await fresh();
    const results = await Promise.allSettled([simulateDrift(wsId, priya, SOURCE), simulateDrift(wsId, jordan, SOURCE)]);
    const ok = results.filter((r) => r.status === "fulfilled");
    expect(ok.length).toBeGreaterThanOrEqual(1);
    for (const r of results) if (r.status === "rejected") expect((r.reason as { status: number }).status).toBe(409);
    const tiers = await getUnit(wsId, TIERS);
    expect(tiers.version).toBe(2);
    const versions = await store.list<UnitVersion>(ws(wsId).unitVersions(TIERS));
    expect(versions.map((v) => v.version).sort()).toEqual([1, 2]);
    expect((await store.get<{ currentVersion: number }>(ws(wsId).source(SOURCE)))!.currentVersion).toBe(2);
  });

  it("an ingest that fails part way is continued by the next run, without a second version or new units", async () => {
    const wsId = await fresh();
    fakeAi.respond("Prompt diagnose", () => {
      throw new UpstreamError("down");
    });
    await expect(simulateDrift(wsId, priya, SOURCE)).rejects.toMatchObject({ status: 503 });
    const failed = (await store.get<DriftAlert>(ws(wsId).driftAlert(driftAlertId(SOURCE, 2))))!;
    expect(failed).toMatchObject({ phase: "failed", lease: null });
    expect(failed.jobId).toMatch(/^drift_/);
    expect((await getUnit(wsId, TIERS)).servingState).toBe("live");

    fakeAi.reset();
    scriptModel();
    const { alert, alreadyApplied } = await simulateDrift(wsId, priya, SOURCE);
    expect(alreadyApplied).toBe(false);
    expect(alert).toMatchObject({ phase: "complete", jobId: failed.jobId, toVersion: 2 });
    expect((await store.get<{ currentVersion: number }>(ws(wsId).source(SOURCE)))!.currentVersion).toBe(2);
    expect(await store.list(ws(wsId).sourceVersions(SOURCE))).toHaveLength(2);
    expect((await getUnit(wsId, TIERS)).servingState).toBe("stale");
    expect((await store.list<Unit>(ws(wsId).units())).some((u) => u.id.includes("_v2_"))).toBe(false);
  });

  it("a drift ingest job resumed from the ingest screen keeps the drift hooks", () => {
    expect(hooksForJob("drift_rx-pricing_v2_abc")).toBe(DRIFT_INGEST_HOOKS);
    expect(hooksForJob("job-123")).toBeUndefined();
  });

  it("keeps unsubmitted edits and shows the proposal as a suggestion beside them", async () => {
    const wsId = await fresh();
    await editUnit(wsId, TIERS, priya, { summary: "My own pending wording." });
    const edited = await getUnit(wsId, TIERS);
    const { alert } = await simulateDrift(wsId, priya, SOURCE);
    const u = await getUnit(wsId, TIERS);
    expect(u.version).toBe(edited.version);
    expect(u.summary).toBe("My own pending wording.");
    expect(u.servingState).toBe("stale");
    const o = alert.outcomes.find((x) => x.unitId === TIERS)!;
    expect(o).toMatchObject({ kind: "suggested", reason: "unsubmitted_edits" });
    expect(JSON.stringify(o.suggestion!.body)).toContain("15 dollar copay");
  });

  it("a never published unit gets the Source changed warning, checks rerun and approvals in flight withdrawn", async () => {
    const wsId = await fresh();
    // A draft unit on the tier table section that is in review with a peer approval.
    const tiers = await getUnit(wsId, TIERS);
    await store.set(ws(wsId).unit("u_new_en"), {
      ...tiers,
      title: "Tier table notes",
      variantGroupId: "vg_new",
      version: 1,
      status: "in_review",
      published: null,
      retrievable: false,
      servingState: null,
      regulatedClass: "legal",
    } satisfies Unit);
    // In review: peer approved, legal pending.
    const review = (stage: "peer" | "legal", decision: Review["decision"]): Review => ({
      unitId: "u_new_en",
      version: 1,
      stage,
      requestedBy: "priya",
      decidedBy: decision ? "marcus" : null,
      decision,
      comment: "",
      attestation: false,
      decidedAt: decision ? "2026-11-30T00:00:00.000Z" : null,
    });
    await store.set(ws(wsId).review("u_new_en__v1__peer"), review("peer", "approved"));
    await store.set(ws(wsId).review("u_new_en__v1__legal"), review("legal", null));

    const { alert } = await simulateDrift(wsId, priya, SOURCE);
    const u = await getUnit(wsId, "u_new_en");
    expect(u).toMatchObject({ status: "draft", version: 2, servingState: null, published: null });
    expect(u.sourceChange).toMatchObject({ alertId: alert.id, unitVersion: 2, toVersion: 2 });
    expect(alert.outcomes.find((o) => o.unitId === "u_new_en")).toMatchObject({ kind: "source_changed", approvalsWithdrawn: true });
    // No proposal and no AI call for it.
    expect(fakeAi.calls.filter(isDrift).some((c) => c.user.includes("Tier table notes"))).toBe(false);
    // The old approval stays as history on version 1 and no review exists for version 2.
    const reviews = await store.list<Review>(ws(wsId).reviews());
    expect(reviews.filter((r) => r.unitId === "u_new_en" && r.version === 2)).toEqual([]);
    expect(reviews.some((r) => r.unitId === "u_new_en" && r.version === 1 && r.decision === "approved")).toBe(true);
    // The pending legal review of the old version is withdrawn.
    expect(reviews.some((r) => r.unitId === "u_new_en" && r.version === 1 && r.stage === "legal")).toBe(false);
    expect(await store.get(ws(wsId).check(`u_new_en__v2`))).not.toBeNull();
  });

  it("retired units are ignored", async () => {
    const wsId = await fresh();
    const tiers = await getUnit(wsId, TIERS);
    await store.set(ws(wsId).unit("u_old_en"), { ...tiers, title: "Old tiers", variantGroupId: "vg_old", status: "retired", retrievable: false } satisfies Unit);
    const { alert } = await simulateDrift(wsId, priya, SOURCE);
    expect(alert.outcomes.find((o) => o.unitId === "u_old_en")).toMatchObject({ kind: "ignored" });
    expect(await getUnit(wsId, "u_old_en")).toMatchObject({ version: tiers.version, status: "retired" });
  });

  it("a script proposal whose wording is not in the new source is never saved, and the unit still turns stale", async () => {
    const wsId = await fresh();
    fakeAi.respond(
      (r) => isDrift(r) && unitJson(r).type === "script",
      () => ({ title: "Disclaimer", summary: "s", changeSummary: "c", lines: [{ id: "l1", text: "Prices are always exactly what we say they are today." }] }),
    );
    const { alert } = await simulateDrift(wsId, priya, SOURCE);
    expect(alert.outcomes.find((o) => o.unitId === DISCLAIMER)).toMatchObject({ kind: "not_drafted", reason: "verbatim_not_found" });
    expect(await getUnit(wsId, DISCLAIMER)).toMatchObject({ servingState: "stale", version: 1 });
    // Its Spanish variant has nothing to translate.
    expect(alert.outcomes.find((o) => o.unitId === DISCLAIMER_ES)).toMatchObject({ kind: "not_drafted", reason: "no_english" });
  });

  it("empty model output drafts nothing and says so", async () => {
    const wsId = await fresh();
    fakeAi.reset();
    const { alert } = await simulateDrift(wsId, priya, SOURCE);
    expect(alert.outcomes.find((o) => o.unitId === TIERS)).toMatchObject({ kind: "not_drafted", reason: "invalid_output" });
    expect(await getUnit(wsId, TIERS)).toMatchObject({ servingState: "stale", version: 1, status: "approved" });
  });

  it("only an Author or Admin may simulate, the source must have an update, and an advocate is refused", async () => {
    const wsId = await fresh();
    await expect(simulateDrift(wsId, sam, SOURCE)).rejects.toMatchObject({ status: 403 });
    await expect(simulateDrift(wsId, marcus, SOURCE)).rejects.toMatchObject({ status: 403 });
    await expect(simulateDrift(wsId, priya, "refill-procedure")).rejects.toMatchObject({ status: 404 });
  });

  it("invalidates the retrieval cache, so the next answer sees the stale state", async () => {
    const wsId = await fresh();
    answerFromTiers();
    const live = await ask(wsId, "advocate");
    expect(live.stale).toBe(false);
    await simulateDrift(wsId, priya, SOURCE);
    expect((await ask(wsId, "advocate")).stale).toBe(true);
  });
});

describe("buildDraft", () => {
  const script = {
    title: "D",
    summary: "S",
    body: {
      type: "script" as const,
      usage: "disclaimer" as const,
      lines: [{ id: "l1", text: "x", verbatim: true as const, label: "Verbatim (Legal)" as const }],
      approvedTextHash: "abc",
    },
  };
  it("rejects a script line that is too short or changes the line count", () => {
    expect(buildDraft(script, { title: "D", summary: "S", changeSummary: "c", lines: [{ id: "l1", text: "Prices" }] }, "Prices quoted")).toMatchObject({
      ok: false,
      reason: "verbatim_not_found",
    });
    expect(buildDraft(script, { title: "D", summary: "S", changeSummary: "c", lines: [] }, V2)).toMatchObject({ ok: false, reason: "incomplete" });
  });
  it("accepts a line found word for word and clears the approved hash", () => {
    const d = buildDraft(script, { title: "D", summary: "S", changeSummary: "c", lines: [{ id: "l1", text: NEW_DISCLAIMER }] }, V2);
    expect(d.ok && d.content.body.type === "script" && d.content.body.approvedTextHash).toBe("");
  });
});

describe("markExpiredStale (lazy expiry)", () => {
  it("marks a live unit past its review date stale on read, and answers keep its published copy", async () => {
    const wsId = await fresh();
    answerFromTiers();
    await store.update(ws(wsId).unit(TIERS), { reviewBy: "2020-01-01T00:00:00.000Z" });
    invalidateRetrievalCache(wsId);
    const r = await ask(wsId, "advocate");
    expect(r.citations[0]).toMatchObject({ unitId: TIERS, version: 1 });
    expect(r.stale).toBe(true);
    expect((await getUnit(wsId, TIERS)).servingState).toBe("stale");
    const events = await store.list<AuditEvent>(ws(wsId).audit(), [["action", "==", "unit_review_expired"]]);
    expect(events.map((e) => e.targetId)).toEqual([TIERS]);
  });

  it("leaves units in date alone and does not write", async () => {
    const wsId = await fresh();
    const tiers = { ...(await getUnit(wsId, TIERS)), id: TIERS };
    const out = await markExpiredStale(wsId, [tiers]);
    expect(out[0]).toBe(tiers);
  });
});
