import { fakeAi } from "@/lib/ai/fakeAi";
import { runChecks, runChecksForSource, hasFailing, checkRunId, CHECK_NAMES } from "@/lib/checks";
import { getMemoryStore } from "@/lib/db/memoryStore";
import { ws } from "@/lib/db/paths";
import type { CheckRun, Source, Unit } from "@/lib/domain/schemas";
import { DEFAULT_THRESHOLDS, getThresholds } from "@/lib/settings/thresholds";

const store = getMemoryStore();
let n = 0;
const newWs = () => `w-checks-${++n}`;
const DIM = 768;
const FUTURE = "2099-01-01T00:00:00.000Z";

/** Unit vector with the given cosine to e0. */
function vec(cosine: number): number[] {
  const v = new Array<number>(DIM).fill(0);
  v[0] = cosine;
  v[1] = Math.sqrt(1 - cosine * cosine);
  return v;
}
const base = vec(1);

function unit(over: Partial<Unit> = {}): Unit {
  return {
    type: "article",
    kb: "pharmacy",
    language: "en",
    variantGroupId: "g-main",
    title: "Prescription copays",
    summary: "How copays work.",
    body: { type: "article", sections: [{ heading: "Copays", text: "Tier 1 costs $10." }] },
    regulatedClass: "none",
    intentIds: ["rx_pricing"],
    domain: "pharmacy",
    topic: "pricing",
    subtopic: "copay",
    ownerId: "u1",
    version: 1,
    status: "draft",
    contentHash: "h",
    draftEmbedding: base,
    published: null,
    retrievable: false,
    servingState: null,
    sourceRefs: [{ sourceId: "src1", sourceVersion: 1, sectionId: "s1", sectionHash: "x" }],
    reviewBy: FUTURE,
    expiresAt: null,
    canonicalOf: null,
    translationOf: null,
    embeddingModel: "fake",
    origin: "ai_extracted",
    aiRationale: "r",
    aiConfidence: 0.9,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...over,
  };
}

const script = (lines: string[], over: Partial<Unit> = {}): Unit =>
  unit({
    type: "script",
    body: {
      type: "script",
      usage: "disclaimer",
      lines: lines.map((text, i) => ({ id: `l${i}`, text, verbatim: true as const, label: "Verbatim (Legal)" as const })),
      approvedTextHash: "",
    },
    ...over,
  });

async function setup(units: Record<string, Unit> = {}) {
  fakeAi.reset();
  const wsId = newWs();
  const src: Source = {
    title: "Source",
    kb: "pharmacy",
    ownerId: "u1",
    sourceOfRecord: { system: "Upload", reference: "SOP-1" },
    currentVersion: 1,
    status: "ready",
    diagnosis: { docType: "x", quality: "good", issues: [], language: "en" },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  await store.set(ws(wsId).source("src1"), src);
  for (const [id, u] of Object.entries(units)) await store.set(ws(wsId).unit(id), u);
  return wsId;
}

const result = (run: CheckRun, name: string) => run.results.find((r) => r.check === name)!;

describe("runChecks", () => {
  it("returns all seven checks, passing for a clean unit with a Spanish variant", async () => {
    const es = unit({ language: "es", translationOf: "en1", draftEmbedding: vec(0.2) });
    const wsId = await setup({ en1: unit(), es1: es });
    const run = await runChecks(wsId, { ...unit(), id: "en1" });
    expect(run.results.map((r) => r.check)).toEqual(CHECK_NAMES);
    expect(run.results.map((r) => r.status)).toEqual(["pass", "pass", "pass", "pass", "pass", "pass", "pass"]);
    expect(hasFailing(run)).toBe(false);
  });

  it("saves one run per unit and version, overwriting on a re run", async () => {
    const wsId = await setup({ en1: unit() });
    await runChecks(wsId, { ...unit(), id: "en1" });
    await runChecks(wsId, { ...unit(), id: "en1" });
    const saved = await store.list<CheckRun>(ws(wsId).checks());
    expect(saved.map((s) => s.id)).toEqual([checkRunId("en1", 1)]);
    expect(saved[0].targetId).toBe("en1");
  });

  it("fails PHI found in unit text", async () => {
    const u = unit({ body: { type: "article", sections: [{ heading: "Call", text: "Ask for Alice Johnson, H1234567890." }] } });
    const wsId = await setup({ en1: u });
    const run = await runChecks(wsId, { ...u, id: "en1" });
    const r = result(run, "phi");
    expect(r.status).toBe("fail");
    expect(r.evidence).not.toContain("Alice");
    expect(hasFailing(run)).toBe(true);
  });
});

describe("duplicates", () => {
  const other = (cos: number, over: Partial<Unit> = {}) =>
    unit({ variantGroupId: "g-other", title: "Other", draftEmbedding: vec(cos), ...over });

  it("fails at cosine 0.96", async () => {
    const wsId = await setup({ en1: unit(), o1: other(0.96) });
    const r = result(await runChecks(wsId, { ...unit(), id: "en1" }), "duplicates");
    expect(r.status).toBe("fail");
    const ev = JSON.parse(r.evidence);
    expect(ev).toMatchObject({ otherUnitId: "o1", kind: "duplicate" });
    expect(ev.cosine).toBeCloseTo(0.96, 3);
  });

  it("warns at 0.90 with the difference from the model", async () => {
    const wsId = await setup({
      en1: unit(),
      o1: other(0.9, { body: { type: "article", sections: [{ heading: "Copays", text: "Tier 1 costs $15." }] } }),
    });
    fakeAi.respond("duplicate.v1", () => ({ difference: "conflicting_facts", reason: "Different amount." }));
    const r = result(await runChecks(wsId, { ...unit(), id: "en1" }), "duplicates");
    expect(r.status).toBe("warn");
    const ev = JSON.parse(r.evidence);
    expect(ev).toMatchObject({ otherUnitId: "o1", kind: "near_duplicate", difference: "conflicting_facts" });
    expect(ev.diff.a).toContain("$10");
    expect(ev.diff.b).toContain("$15");
  });

  it("passes below the near duplicate threshold", async () => {
    const wsId = await setup({ en1: unit(), o1: other(0.5) });
    expect(result(await runChecks(wsId, { ...unit(), id: "en1" }), "duplicates").status).toBe("pass");
  });

  it("ignores retired units, other knowledge bases, other languages and own variants", async () => {
    const wsId = await setup({
      en1: unit(),
      a: other(0.99, { status: "retired" }),
      b: other(0.99, { kb: "member_services" }),
      c: other(0.99, { language: "es" }),
      d: unit({ language: "es", translationOf: "en1", draftEmbedding: vec(0.99) }),
    });
    expect(result(await runChecks(wsId, { ...unit(), id: "en1" }), "duplicates").status).toBe("pass");
  });

  it("uses workspace thresholds when saved", async () => {
    const wsId = await setup({ en1: unit(), o1: other(0.96) });
    await store.set(ws(wsId).thresholds(), { ...DEFAULT_THRESHOLDS, duplicateCosine: 0.99 });
    const r = result(await runChecks(wsId, { ...unit(), id: "en1" }), "duplicates");
    expect(r.status).toBe("warn");
  });
});

describe("classification", () => {
  it("fails when confidence is 0.6", async () => {
    const u = unit({ aiConfidence: 0.6 });
    const wsId = await setup({ en1: u });
    expect(result(await runChecks(wsId, { ...u, id: "en1" }), "classification").status).toBe("fail");
  });
  it("fails with no intent", async () => {
    const u = unit({ intentIds: [] });
    const wsId = await setup({ en1: u });
    expect(result(await runChecks(wsId, { ...u, id: "en1" }), "classification").status).toBe("fail");
  });
});

describe("completeness", () => {
  const task = (steps: unknown, trigger = "When asked"): Unit =>
    unit({ type: "task", body: { type: "task", trigger, inputs: [], steps: steps as never } });

  it("fails an article without sections", async () => {
    const u = unit({ body: { type: "article", sections: [] } });
    const wsId = await setup({ en1: u });
    expect(result(await runChecks(wsId, { ...u, id: "en1" }), "completeness").status).toBe("fail");
  });
  it("fails a decision without branches", async () => {
    const u = task([{ id: "s1", kind: "decision", text: "Eligible?" }]);
    const wsId = await setup({ en1: u });
    expect(result(await runChecks(wsId, { ...u, id: "en1" }), "completeness").status).toBe("fail");
  });
  it("fails a next that points to a missing step", async () => {
    const u = task([{ id: "s1", kind: "instruction", text: "Do it", next: "s9" }]);
    const wsId = await setup({ en1: u });
    expect(result(await runChecks(wsId, { ...u, id: "en1" }), "completeness").status).toBe("fail");
  });
  it("fails a branch that points to a missing step", async () => {
    const u = task([{ id: "s1", kind: "decision", text: "Q", branches: [{ condition: "Yes", next: "nope" }] }]);
    const wsId = await setup({ en1: u });
    expect(result(await runChecks(wsId, { ...u, id: "en1" }), "completeness").status).toBe("fail");
  });
  it("passes a complete task", async () => {
    const u = task([
      { id: "s1", kind: "decision", text: "Q", branches: [{ condition: "Yes", next: "s2" }] },
      { id: "s2", kind: "escalate", text: "Hand over" },
    ]);
    const wsId = await setup({ en1: u });
    expect(result(await runChecks(wsId, { ...u, id: "en1" }), "completeness").status).toBe("pass");
  });
  it("fails a script without lines", async () => {
    const u = script([]);
    const wsId = await setup({ en1: u });
    expect(result(await runChecks(wsId, { ...u, id: "en1" }), "completeness").status).toBe("fail");
  });
});

describe("source of record", () => {
  it("fails without sourceRefs", async () => {
    const u = unit({ sourceRefs: [] });
    const wsId = await setup({ en1: u });
    expect(result(await runChecks(wsId, { ...u, id: "en1" }), "sourceOfRecord").status).toBe("fail");
  });
  it("fails when the source has no reference", async () => {
    const wsId = await setup({ en1: unit() });
    await store.update(ws(wsId).source("src1"), { sourceOfRecord: { system: "Upload", reference: "" } });
    expect(result(await runChecks(wsId, { ...unit(), id: "en1" }), "sourceOfRecord").status).toBe("fail");
  });
});

describe("parity", () => {
  it("warns when the Spanish variant tracks an older version", async () => {
    const en = unit({ version: 3 });
    const es = unit({ language: "es", translationOf: "en1", version: 2, draftEmbedding: vec(0.2) });
    const wsId = await setup({ en1: en, es1: es });
    expect(result(await runChecks(wsId, { ...en, id: "en1" }), "parity").status).toBe("warn");
  });
  it("warns when there is no Spanish variant", async () => {
    const wsId = await setup({ en1: unit() });
    expect(result(await runChecks(wsId, { ...unit(), id: "en1" }), "parity").status).toBe("warn");
  });
  it("fails a script with 2 English lines and 1 Spanish line", async () => {
    const en = script(["Line one.", "Line two."]);
    const es = script(["Linea uno."], { language: "es", translationOf: "en1", draftEmbedding: vec(0.2) });
    const wsId = await setup({ en1: en, es1: es });
    expect(result(await runChecks(wsId, { ...en, id: "en1" }), "parity").status).toBe("fail");
    expect(result(await runChecks(wsId, { ...es, id: "es1" }), "parity").status).toBe("fail");
  });
  it("fails a Spanish unit with no English original", async () => {
    const es = unit({ language: "es", translationOf: "gone" });
    const wsId = await setup({ es1: es });
    expect(result(await runChecks(wsId, { ...es, id: "es1" }), "parity").status).toBe("fail");
  });
});

describe("review date", () => {
  it("fails when reviewBy is in the past", async () => {
    const u = unit({ reviewBy: "2020-01-01T00:00:00.000Z" });
    const wsId = await setup({ en1: u });
    expect(result(await runChecks(wsId, { ...u, id: "en1" }), "reviewDate").status).toBe("fail");
  });
  it("fails when expiresAt is before reviewBy", async () => {
    const u = unit({ expiresAt: "2098-01-01T00:00:00.000Z" });
    const wsId = await setup({ en1: u });
    expect(result(await runChecks(wsId, { ...u, id: "en1" }), "reviewDate").status).toBe("fail");
  });
});

describe("runChecksForSource", () => {
  it("counts fails and warns across units", async () => {
    const bad = unit({ aiConfidence: 0.1, variantGroupId: "g-bad", draftEmbedding: vec(0.3) });
    const wsId = await setup({ a: unit(), b: bad });
    const r = await runChecksForSource({ wsId, sourceId: "src1", version: 1, unitIds: ["a", "b"] });
    expect(r.fails).toBe(1);
    expect(r.warns).toBe(2); // each unit lacks a Spanish variant
  });
  it("handles no units", async () => {
    const wsId = await setup();
    expect(await runChecksForSource({ wsId, sourceId: "src1", version: 1, unitIds: [] })).toMatchObject({
      fails: 0,
      warns: 0,
    });
  });
});

describe("getThresholds", () => {
  it("returns defaults when nothing is saved", async () => {
    expect(await getThresholds(newWs())).toEqual(DEFAULT_THRESHOLDS);
  });
});
