import { storePage } from "@/lib/db/pagedList";
import { getMemoryStore } from "@/lib/db/memoryStore";
import { ws } from "@/lib/db/paths";
import type { ListOptions, Store } from "@/lib/db/store";
import { pageParam } from "@/lib/paging";
import { listGaps, loadGapPage } from "@/lib/gaps/gaps";
import { loadAuditPage, loadHandoffPage, loadTracePage } from "@/lib/platform/lists";
import { recentJobs } from "@/lib/studio/data";

const store = getMemoryStore();
let n = 0;
const freshWs = () => `w-paged-${++n}-${Date.now()}`;
/** An ISO time `i` minutes after a fixed start, so order is easy to read. */
const at = (i: number) => new Date(Date.UTC(2026, 10, 30, 9, i)).toISOString();

beforeEach(() => {
  vi.stubEnv("STORE", "memory");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("storePage", () => {
  it("counts the whole collection and reads one page in order, a page past the end shows the last page", async () => {
    const col = `paged/${freshWs()}/rows`;
    for (let i = 0; i < 7; i++) await store.set(`${col}/r${i}`, { at: at(i), body: "long" });
    const page = (p: number) => storePage<{ at: string }>(store, col, { orderBy: ["at", "desc"], select: ["at"], page: p, size: 3 });
    expect(await page(1)).toEqual({
      items: [
        { id: "r6", at: at(6) },
        { id: "r5", at: at(5) },
        { id: "r4", at: at(4) },
      ],
      page: 1,
      pages: 3,
      total: 7,
      size: 3,
    });
    expect((await page(3)).items.map((r) => r.id)).toEqual(["r0"]);
    expect(await page(9)).toMatchObject({ page: 3, items: [{ id: "r0" }] });
    expect(await storePage(store, `paged/${freshWs()}/none`, { orderBy: ["at", "desc"], select: ["at"], page: 4 })).toEqual({
      items: [],
      page: 1,
      pages: 1,
      total: 0,
      size: 25,
    });
  });
});

describe("storePage with odd page numbers", () => {
  /** A store that records every offset and refuses one past the end, as a careful backend would. */
  function recording(rows: number) {
    const offsets: number[] = [];
    const s = {
      count: async () => rows,
      list: async (_col: string, _w: unknown, _o: unknown, limit: number, opts: ListOptions = {}) => {
        const offset = opts.offset ?? 0;
        offsets.push(offset);
        if (offset > 2 ** 31 - 1 || (rows > 0 && offset >= rows)) throw new Error(`offset ${offset} past the end`);
        return Array.from({ length: Math.max(0, Math.min(limit, rows - offset)) }, (_, i) => ({ id: `r${offset + i}`, at: "x" }));
      },
    } as unknown as Store;
    return { s, offsets };
  }
  const read = (s: Store, page: number) => storePage(s, "c", { orderBy: ["at", "desc"], select: ["at"], page, size: 25 });

  it("never reads past the end for huge, past the end, zero, negative or non numeric pages", async () => {
    for (const raw of ["90000000", "999999999999", "400", "0", "-3", "abc", "2abc", undefined]) {
      const { s, offsets } = recording(60);
      const r = await read(s, pageParam(raw));
      expect(offsets.every((o) => o < 60)).toBe(true);
      expect(offsets).toHaveLength(1);
      expect(r.page).toBe(["0", "-3", "abc", "2abc", undefined].includes(raw) ? 1 : 3);
      expect(r.items[0].id).toBe(r.page === 1 ? "r0" : "r50");
    }
    // Raw numbers that bypass the parser are clamped too.
    for (const page of [Number.MAX_SAFE_INTEGER, Infinity, NaN, -1, 2.9]) {
      const { s, offsets } = recording(60);
      await read(s, page);
      expect(offsets.every((o) => o < 60)).toBe(true);
    }
    const empty = recording(0);
    expect(await read(empty.s, 50)).toMatchObject({ items: [], page: 1, pages: 1, total: 0 });
    expect(empty.offsets).toEqual([]);
  });

  it("clamps a past the end page on a real trace list to the last page", async () => {
    const wsId = freshWs();
    for (let i = 0; i < 3; i++) await store.set(ws(wsId).trace(`t${i}`), { traceId: `t${i}`, channel: "advocate", question: "q", decision: "answered", createdAt: at(i) });
    for (const raw of ["90000000", "4", "0", "-1", "two"]) {
      const r = await loadTracePage(wsId, pageParam(raw), 2);
      const last = raw === "90000000" || raw === "4";
      expect(r).toMatchObject({ page: last ? 2 : 1, pages: 2, total: 3 });
      expect(r.items.map((t) => t.id)).toEqual(last ? ["t0"] : ["t2", "t1"]);
    }
  });
});

describe("loadTracePage", () => {
  it("lists traces newest first, 25 a page by default, with only the table's fields", async () => {
    const wsId = freshWs();
    for (let i = 0; i < 27; i++) {
      await store.set(ws(wsId).trace(`t${i}`), {
        traceId: `t${i}`,
        channel: "advocate",
        persona: "sam",
        question: `Question ${i}`,
        decision: i % 2 ? "answered" : "abstained",
        createdAt: at(i),
        totalMs: 900,
        steps: [{ name: "retrieve", detail: "large" }],
        risk: { tier: "R0", decidedBy: "rule", expedited: false },
      });
    }
    const first = await loadTracePage(wsId, 1);
    expect(first).toMatchObject({ page: 1, pages: 2, total: 27, size: 25 });
    expect(first.items).toHaveLength(25);
    expect(first.items[0]).toEqual({
      id: "t26",
      traceId: "t26",
      channel: "advocate",
      question: "Question 26",
      decision: "abstained",
      createdAt: at(26),
      totalMs: 900,
      risk: { tier: "R0", decidedBy: "rule", expedited: false },
    });
    const second = await loadTracePage(wsId, 2);
    expect(second.items.map((t) => t.traceId)).toEqual(["t1", "t0"]);
    // The overview's five most recent use the same loader.
    expect((await loadTracePage(wsId, 1, 5)).items.map((t) => t.traceId)).toEqual(["t26", "t25", "t24", "t23", "t22"]);
  });
});

describe("loadHandoffPage", () => {
  it("lists handoffs newest first with injectable page size", async () => {
    const wsId = freshWs();
    for (let i = 0; i < 5; i++) {
      await store.set(ws(wsId).handoff(`h${i}`), {
        traceId: `t${i}`,
        channel: "member",
        tier: "R3",
        category: "safety",
        routeTo: "Care team",
        expedited: i === 4,
        createdAt: at(i),
      });
    }
    const p1 = await loadHandoffPage(wsId, 1, 2);
    expect(p1).toMatchObject({ page: 1, pages: 3, total: 5 });
    expect(p1.items[0]).toEqual({ id: "h4", traceId: "t4", channel: "member", tier: "R3", category: "safety", routeTo: "Care team", expedited: true, createdAt: at(4) });
    expect((await loadHandoffPage(wsId, 3, 2)).items.map((h) => h.id)).toEqual(["h0"]);
  });
});

describe("loadAuditPage", () => {
  async function seedAudit(wsId: string) {
    const ev = (i: number, action: string, actorId: string, day = "2026-11-30") => ({
      action,
      actorId,
      actorRole: "author",
      targetType: "unit",
      targetId: `u${i}`,
      before: { title: `before ${i}` },
      after: { title: `after ${i}` },
      at: `${day}T09:${String(i).padStart(2, "0")}:00.000Z`,
    });
    for (let i = 0; i < 6; i++) await store.set(ws(wsId).auditEvent(`a${i}`), ev(i, i % 2 ? "review_approved" : "unit_submitted", i < 3 ? "priya" : "marcus"));
    await store.set(ws(wsId).auditEvent("old"), ev(7, "unit_submitted", "dana", "2026-11-29"));
  }

  it("filters every event before paging, newest first, with whole events for the page's rows", async () => {
    const wsId = freshWs();
    await seedAudit(wsId);
    const all = await loadAuditPage(wsId, {}, 1, 3);
    expect(all).toMatchObject({ page: 1, pages: 3, total: 7, actors: ["dana", "marcus", "priya"] });
    expect(all.items.map((e) => e.id)).toEqual(["a5", "a4", "a3"]);
    expect(all.items[0]).toMatchObject({ targetId: "u5", before: { title: "before 5" }, after: { title: "after 5" }, actorRole: "author" });

    const submitted = await loadAuditPage(wsId, { action: "unit_submitted" }, 2, 2);
    expect(submitted).toMatchObject({ page: 2, pages: 2, total: 4 });
    expect(submitted.items.map((e) => e.id)).toEqual(["a0", "old"]);
    // The person list always covers the whole log, not the filtered page.
    expect(submitted.actors).toEqual(["dana", "marcus", "priya"]);

    const day = await loadAuditPage(wsId, { actor: "priya", date: "2026-11-30" }, 1, 25);
    expect(day.items.map((e) => e.id)).toEqual(["a2", "a1", "a0"]);
    expect((await loadAuditPage(wsId, { actor: "nobody" }, 3, 25))).toMatchObject({ items: [], total: 0, page: 1, pages: 1 });
  });
});

describe("loadGapPage", () => {
  it("filters by knowledge base before paging, in the same order as listGaps, without embeddings", async () => {
    const wsId = freshWs();
    const gap = (i: number, kb: string, lastSeen: string, extra: object = {}) => ({
      questionScrubbed: `Question ${i}`,
      kb,
      language: "en",
      count: i + 1,
      firstSeen: at(0),
      lastSeen,
      traceIds: [`t${i}`],
      embedding: Array.from({ length: 768 }, () => 0.1),
      drafting: null,
      ...extra,
    });
    await store.set(ws(wsId).unit("u_draft"), { title: "Draft answer", status: "draft", servingState: "draft", published: null, version: 1 });
    await store.set(ws(wsId).gap("g_a"), gap(0, "pharmacy", at(5)));
    await store.set(ws(wsId).gap("g_b"), gap(1, "pharmacy", at(5), { draftUnitId: "u_draft", draftKind: "answer" }));
    await store.set(ws(wsId).gap("g_c"), gap(2, "member_services", at(9)));
    await store.set(ws(wsId).gap("g_d"), gap(3, "pharmacy", at(1)));

    const whole = await listGaps(wsId);
    const p1 = await loadGapPage(wsId, {}, 1, 2);
    const p2 = await loadGapPage(wsId, {}, 2, 2);
    expect([...p1.items, ...p2.items]).toEqual(whole);
    expect(p1.items.map((g) => g.id)).toEqual(["g_c", "g_a"]);
    expect(p1).toMatchObject({ total: 4, pages: 2 });
    expect(p2.items[0]).toMatchObject({ id: "g_b", draft: { id: "u_draft", title: "Draft answer" }, draftClosed: false });
    expect(p2.items[0]).not.toHaveProperty("embedding");

    const pharmacy = await loadGapPage(wsId, { kb: "pharmacy" }, 2, 2);
    expect(pharmacy).toMatchObject({ total: 3, pages: 2, page: 2 });
    expect(pharmacy.items.map((g) => g.id)).toEqual(["g_d"]);
  });
});

describe("recentJobs", () => {
  it("reads only the newest jobs, newest first, with the resumable rule", async () => {
    const wsId = freshWs();
    const job = (i: number, extra: object = {}) => ({
      fileName: `file${i}.pdf`,
      steps: [{ name: "received", status: "passed" }],
      status: "complete",
      gcsUri: null,
      interrupted: false,
      rawHash: "h",
      unitIds: [],
      createdAt: at(i),
      updatedAt: at(i),
      ...extra,
    });
    for (let i = 0; i < 12; i++) await store.set(ws(wsId).ingestJob(`j${i}`), job(i));
    await store.set(ws(wsId).ingestJob("j_resume"), job(30, { status: "failed", gcsUri: "gs://b/f", interrupted: true, sourceId: "s1" }));
    const jobs = await recentJobs(wsId);
    expect(jobs).toHaveLength(10);
    expect(jobs[0]).toEqual({
      id: "j_resume",
      fileName: "file30.pdf",
      sourceId: "s1",
      steps: [{ name: "received", status: "passed" }],
      status: "failed",
      resumable: true,
    });
    expect(jobs.slice(1, 4).map((j) => j.id)).toEqual(["j11", "j10", "j9"]);
    expect((await recentJobs(wsId, 20)).map((j) => j.id).slice(-1)).toEqual(["j0"]);
  });
});
