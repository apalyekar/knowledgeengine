import { NextRequest } from "next/server";
import { SESSION_COOKIE, signSession } from "@/lib/auth/session";
import { INGEST_COPY } from "@/lib/copy/ingest";
import { SOURCES_SCREEN } from "@/lib/copy/studio";
import { jobSourceRemoved, runIngest } from "@/lib/pipeline/ingest";
import { ws } from "@/lib/db/paths";
import type { Edge, Review, Source } from "@/lib/domain/schemas";
import type { Actor } from "@/lib/governance/common";
import { reviewId } from "@/lib/governance/reviews";
import { planSourceRemoval, removeSource } from "@/lib/governance/sources";
import { loadSnapshot } from "@/lib/retrieval/cache";
import { ACTORS, auditLog, getUnit, httpError, setup, source, store, unit } from "./helpers";

const current = vi.hoisted(() => ({ wsId: "", showcase: false }));
vi.mock("@/lib/workspace/current", () => ({
  getCurrentWorkspace: async () => ({ wsId: current.wsId, created: false, showcase: current.showcase }),
}));

import { POST as removeRoute } from "@/app/api/internal/sources/[id]/remove/route";

const JORDAN: Actor = { personaId: "jordan", role: "admin" };
const published = (version: number, title = "Copays") => ({
  version,
  title,
  summary: "s",
  body: { type: "article" as const, sections: [{ heading: "Copays", text: "Tier 1 costs $10." }] },
  searchText: "copays",
  embedding: new Array<number>(768).fill(0),
  publishedAt: "2026-01-01T00:00:00.000Z",
  publishedBy: "marcus",
});
const ref2 = { sourceId: "src2", sourceVersion: 1, sectionId: "s1", sectionHash: "y" };

/** src1 only: a live article (EN and ES) and an in review draft; shared with src2: a live article. */
async function workspace() {
  const wsId = await setup({
    only_en: unit({ status: "approved", published: published(1), retrievable: true, servingState: "live", variantGroupId: "g_only" }),
    only_es: unit({ status: "approved", language: "es", published: published(1), retrievable: true, servingState: "live", variantGroupId: "g_only", translationOf: "only_en" }),
    pending: unit({ status: "in_review" }),
    shared: unit({
      status: "approved",
      published: published(1, "Shared"),
      retrievable: true,
      servingState: "live",
      sourceRefs: [{ sourceId: "src1", sourceVersion: 1, sectionId: "s2", sectionHash: "z" }, ref2],
    }),
    elsewhere: unit({ status: "approved", published: published(1, "Elsewhere"), retrievable: true, servingState: "live", sourceRefs: [ref2] }),
  });
  await store.set(ws(wsId).source("src2"), source({ title: "Other document" }));
  const open: Review = { unitId: "pending", version: 1, stage: "peer", requestedBy: "priya", decidedBy: null, decision: null, comment: "", attestation: false, decidedAt: null };
  await store.set(ws(wsId).review(reviewId("pending", 1, "peer")), open);
  const link: Edge = { from: "shared", to: "only_en", type: "uses", createdBy: "system:extraction" };
  await store.set(ws(wsId).edge("e_shared_only"), link);
  const merged: Edge = { from: "old", to: "only_en", type: "duplicate_of", createdBy: "dana" };
  await store.set(ws(wsId).edge("e_dup_old_only"), merged);
  return wsId;
}

describe("removing a document", () => {
  it("retires pieces whose only source it is, keeps shared pieces with fewer references, and withdraws drafts", async () => {
    const wsId = await workspace();
    expect(await planSourceRemoval(wsId, "src1")).toEqual({ retire: ["only_en", "only_es", "pending"], keep: ["shared"], drafts: 1, held: [] });
    // Warm the retrieval cache so the removal must clear it.
    expect((await loadSnapshot(wsId)).units.map((u) => u.id)).toContain("only_en");

    const result = await removeSource(wsId, ACTORS.dana, "src1");
    expect(result).toMatchObject({ alreadyRemoved: false, retire: ["only_en", "only_es", "pending"], keep: ["shared"], linksRemoved: 1 });

    for (const id of ["only_en", "only_es", "pending"]) {
      expect(await getUnit(wsId, id)).toMatchObject({ status: "retired", retrievable: false });
    }
    // The published copy stays for history.
    expect((await getUnit(wsId, "only_en")).published?.version).toBe(1);
    const shared = await getUnit(wsId, "shared");
    expect(shared).toMatchObject({ status: "approved", retrievable: true });
    expect(shared.sourceRefs).toEqual([ref2]);
    expect(await getUnit(wsId, "elsewhere")).toMatchObject({ status: "approved", retrievable: true });
    expect(await store.get(ws(wsId).review(reviewId("pending", 1, "peer")))).toBeNull();
    expect(await store.get(ws(wsId).edge("e_shared_only"))).toBeNull();
    expect(await store.get(ws(wsId).edge("e_dup_old_only"))).not.toBeNull();
    expect((await store.get<Source>(ws(wsId).source("src1")))?.status).toBe("retired");

    // The cache was cleared, so answers stop using the pieces at once.
    expect((await loadSnapshot(wsId)).units.map((u) => u.id).sort()).toEqual(["elsewhere", "shared"]);

    const event = (await auditLog(wsId)).find((e) => e.action === "source_removed");
    expect(event).toMatchObject({ actorId: "dana", targetId: "src1", after: { piecesRetired: 3, piecesKept: 1, linksRemoved: 1 } });
  });

  it("changes nothing when run again", async () => {
    const wsId = await workspace();
    await removeSource(wsId, JORDAN, "src1");
    const again = await removeSource(wsId, JORDAN, "src1");
    expect(again).toEqual({ retire: [], keep: [], drafts: 0, held: [], alreadyRemoved: true, linksRemoved: 0 });
    expect((await auditLog(wsId)).filter((e) => e.action === "source_removed")).toHaveLength(1);
  });

  it("is limited to Legal and Admin, with an audited 403", async () => {
    const wsId = await workspace();
    for (const actor of [ACTORS.priya, ACTORS.marcus, ACTORS.lena, ACTORS.sam]) {
      expect((await httpError(removeSource(wsId, actor, "src1"))).status).toBe(403);
    }
    expect((await auditLog(wsId)).filter((e) => e.action === "denied").length).toBeGreaterThanOrEqual(4);
    expect((await getUnit(wsId, "only_en")).status).toBe("approved");
  });

  it("returns 404 for an unknown document", async () => {
    const wsId = await workspace();
    expect((await httpError(removeSource(wsId, ACTORS.dana, "nope"))).status).toBe(404);
  });
});

describe("remove document route", () => {
  const SECRET = "remove route secret";
  const req = (personaId: string) =>
    new NextRequest("http://localhost/api/internal/sources/src1/remove", {
      method: "POST",
      headers: { cookie: `${SESSION_COOKIE}=${signSession(personaId, SECRET)}`, host: "localhost" },
    });
  const ctx = { params: Promise.resolve({ id: "src1" }) };
  beforeEach(() => {
    vi.stubEnv("SESSION_SECRET", SECRET);
    current.showcase = false;
  });
  afterEach(() => vi.unstubAllEnvs());

  it("removes for Legal and reports the counts", async () => {
    current.wsId = await workspace();
    const res = await removeRoute(req("dana"), ctx);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ alreadyRemoved: false, retired: 3, kept: 1, linksRemoved: 1 });
  });

  it("refuses the shared showcase and roles without the permission", async () => {
    current.wsId = await workspace();
    expect((await removeRoute(req("priya"), ctx)).status).toBe(403);
    current.showcase = true;
    const res = await removeRoute(req("dana"), ctx);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: INGEST_COPY.showcase });
    expect((await getUnit(current.wsId, "only_en")).status).toBe("approved");
  });
});

describe("removal robustness (review fix round)", () => {
  it("decides a merged canonical pair together: English and Spanish are both kept, and Spanish keeps a source", async () => {
    const wsId = await setup({
      canon_en: unit({ status: "approved", published: published(1), retrievable: true, servingState: "live", variantGroupId: "g_canon", sourceRefs: [{ sourceId: "src1", sourceVersion: 1, sectionId: "s1", sectionHash: "x" }, ref2], canonicalOf: ["old"] }),
      canon_es: unit({ status: "approved", language: "es", published: published(1), retrievable: true, servingState: "live", variantGroupId: "g_canon" }),
    });
    await store.set(ws(wsId).source("src2"), source({ title: "Other document" }));
    const r = await removeSource(wsId, ACTORS.dana, "src1");
    expect(r.retire).toEqual([]);
    expect(r.keep.sort()).toEqual(["canon_en", "canon_es"]);
    for (const id of ["canon_en", "canon_es"]) {
      const u = await getUnit(wsId, id);
      expect(u.retrievable).toBe(true);
      expect(u.sourceRefs).toEqual([ref2]);
    }
  });

  it("refuses while an upload of the document is running", async () => {
    const wsId = await workspace();
    await store.set(ws(wsId).ingestJob("job1"), { id: "job1", sourceId: "src1", status: "running", updatedAt: new Date().toISOString(), interrupted: false });
    expect(await httpError(removeSource(wsId, ACTORS.dana, "src1"))).toMatchObject({ status: 409, message: SOURCES_SCREEN.removeBusy });
    expect((await getUnit(wsId, "only_en")).status).toBe("approved");
  });

  it("stops an upload that continues a removed document, and resume refuses it", async () => {
    const wsId = await workspace();
    await removeSource(wsId, ACTORS.dana, "src1");
    const job = await runIngest(
      { wsId, actorId: "priya", actorRole: "author", kb: "pharmacy", sourceId: "src1", file: { name: "src1.md", bytes: new TextEncoder().encode("# New\n\nText.") }, jobId: "job-after" },
      () => {},
    );
    expect(job.status).toBe("stopped");
    expect(job.steps.find((s) => s.name === "duplicate_file")?.detail).toBe(INGEST_COPY.sourceRemoved);
    expect((await store.get<Source>(ws(wsId).source("src1")))?.status).toBe("retired");
    expect(await jobSourceRemoved(wsId, { sourceId: "src1" })).toBe(true);
  });

  it("never makes a piece retrievable again when a publish races its removal", async () => {
    const wsId = await setup({ ready: unit({ status: "approved" }) });
    await removeSource(wsId, ACTORS.dana, "src1");
    const { publishUnit } = await import("@/lib/governance/workflow");
    expect((await httpError(publishUnit(wsId, "ready", ACTORS.marcus))).status).toBe(409);
    expect(await getUnit(wsId, "ready")).toMatchObject({ status: "retired", retrievable: false });
  });

  it("states strictly how many pieces are retired and kept, and that drafts were never served", () => {
    expect(SOURCES_SCREEN.removeDialogBody(3, 0, 0)).toBe("3 pieces that come only from this document will be retired. Answers stop using these pieces right away. The history is kept.");
    const mixed = SOURCES_SCREEN.removeDialogBody(3, 2, 1);
    expect(mixed).toContain("3 pieces that come only from this document will be retired.");
    expect(mixed).toContain("2 pieces that also come from other documents will be kept");
    expect(mixed).toContain("1 of them is a draft not yet published, so it is withdrawn.");
    expect(mixed).toContain("Answers stop using the retired published pieces right away.");
    expect(SOURCES_SCREEN.removeDialogBody(1, 0, 1)).not.toContain("Answers stop");
  });
});

describe("removal review fix round 2", () => {
  it("counts a live piece with a newer draft as published, so answers stop using it", async () => {
    const wsId = await setup({ live_v2: unit({ status: "draft", version: 2, published: published(1), retrievable: true, servingState: "live" }) });
    expect(await planSourceRemoval(wsId, "src1")).toMatchObject({ retire: ["live_v2"], drafts: 0 });
    expect(SOURCES_SCREEN.removeDialogBody(1, 0, 0)).toContain("Answers stop using these pieces right away.");
  });

  it("finishes a removal that stopped after marking the document, on a rerun", async () => {
    const wsId = await workspace();
    await store.update(ws(wsId).source("src1"), { status: "retired" });
    const r = await removeSource(wsId, ACTORS.dana, "src1");
    expect(r.alreadyRemoved).toBe(false);
    expect([...r.retire].sort()).toEqual(["only_en", "only_es", "pending"]);
    expect(await store.get(ws(wsId).edge("e_shared_only"))).toBeNull();
    expect((await auditLog(wsId)).filter((e) => e.action === "source_removed")).toHaveLength(1);
    expect((await removeSource(wsId, ACTORS.dana, "src1")).alreadyRemoved).toBe(true);
    expect((await auditLog(wsId)).filter((e) => e.action === "source_removed")).toHaveLength(1);
  });
});

describe("removing a document that holds a required disclaimer", () => {
  const disclaimerBody = {
    type: "script" as const,
    usage: "disclaimer" as const,
    lines: [{ id: "l1", text: "Prices can change.", verbatim: true as const, label: "Verbatim (Legal)" as const }],
    approvedTextHash: "h",
  };
  const liveScript = (over: Parameters<typeof unit>[0] = {}) =>
    unit({ type: "script", regulatedClass: "legal", status: "approved", published: { ...published(1, "Price disclaimer"), body: disclaimerBody }, retrievable: true, servingState: "live", ...over });
  const link = (from: string, to: string): Edge => ({ from, to, type: "requires_disclaimer", createdBy: "system:extraction" });

  /** src1 holds the disclaimer pair; src2 holds a live price task (EN and ES) that requires it. */
  async function held() {
    const wsId = await setup({
      disc_en: liveScript({ variantGroupId: "g_disc" }),
      disc_es: liveScript({ variantGroupId: "g_disc", language: "es" }),
      task_en: unit({ type: "task", status: "approved", published: published(1, "Checking a price"), retrievable: true, servingState: "live", sourceRefs: [ref2] }),
      only_en: unit({ status: "approved", published: published(1), retrievable: true, servingState: "live" }),
    });
    await store.set(ws(wsId).source("src2"), source({ title: "Other document" }));
    await store.set(ws(wsId).edge("e_task_disc"), link("task_en", "disc_en"));
    return wsId;
  }

  it("keeps the disclaimer and its pair serving, says so in the plan and the audit, and keeps the link", async () => {
    const wsId = await held();
    expect(await planSourceRemoval(wsId, "src1")).toEqual({ retire: ["only_en"], keep: [], drafts: 0, held: ["disc_en", "disc_es"] });
    const r = await removeSource(wsId, ACTORS.dana, "src1");
    expect(r).toMatchObject({ retire: ["only_en"], held: ["disc_en", "disc_es"] });
    for (const id of ["disc_en", "disc_es"]) expect(await getUnit(wsId, id)).toMatchObject({ status: "approved", retrievable: true });
    expect((await getUnit(wsId, "only_en")).status).toBe("retired");
    expect(await store.get(ws(wsId).edge("e_task_disc"))).not.toBeNull();
    expect((await loadSnapshot(wsId)).units.map((u) => u.id)).toEqual(expect.arrayContaining(["disc_en", "disc_es", "task_en"]));
    const event = (await auditLog(wsId)).find((e) => e.action === "source_removed");
    expect(event?.after).toMatchObject({ held: ["disc_en", "disc_es"] });
    // A rerun changes nothing and does not audit again.
    expect((await removeSource(wsId, ACTORS.dana, "src1")).alreadyRemoved).toBe(true);
    expect((await auditLog(wsId)).filter((e) => e.action === "source_removed")).toHaveLength(1);
  });

  it("retires the disclaimer on a rerun once no piece that keeps serving requires it", async () => {
    const wsId = await held();
    await removeSource(wsId, ACTORS.dana, "src1");
    await store.update(ws(wsId).unit("task_en"), { status: "retired", retrievable: false });
    const r = await removeSource(wsId, ACTORS.dana, "src1");
    expect([...r.retire].sort()).toEqual(["disc_en", "disc_es"]);
    expect(r.held).toEqual([]);
  });

  it("holds a disclaimer that a held disclaimer requires in turn", async () => {
    const wsId = await held();
    await store.set(ws(wsId).unit("inner"), liveScript());
    await store.set(ws(wsId).edge("e_disc_inner"), link("disc_en", "inner"));
    expect((await planSourceRemoval(wsId, "src1")).held.sort()).toEqual(["disc_en", "disc_es", "inner"]);
  });

  it("does not hold a disclaimer for a piece that is not published, but keeps that piece's link so a later answer withholds", async () => {
    const wsId = await held();
    await store.update(ws(wsId).unit("task_en"), { published: null, retrievable: false, status: "draft" });
    const r = await removeSource(wsId, ACTORS.dana, "src1");
    expect(r.held).toEqual([]);
    expect([...r.retire].sort()).toEqual(["disc_en", "disc_es", "only_en"]);
    expect(await store.get(ws(wsId).edge("e_task_disc"))).not.toBeNull();
  });

  it("removes links of retired pieces that are not disclaimer links from a piece that stays", async () => {
    const wsId = await held();
    await store.set(ws(wsId).edge("e_only_task"), link("only_en", "task_en"));
    await removeSource(wsId, ACTORS.dana, "src1");
    expect(await store.get(ws(wsId).edge("e_only_task"))).toBeNull();
  });

  it("explains the held disclaimers in the dialog and after removal, without hyphens or dashes", () => {
    const one = SOURCES_SCREEN.removeDialogBody(1, 0, 0, 1);
    expect(one).toContain("1 disclaimer stays published, because pieces that keep serving require it");
    const two = SOURCES_SCREEN.removeDialogBody(1, 0, 0, 2);
    expect(two).toContain("2 disclaimers stay published");
    expect(SOURCES_SCREEN.removedNoteHeld(2)).toContain("2 disclaimers stay published");
    for (const text of [one, two, SOURCES_SCREEN.removedNoteHeld(1)]) expect(text).not.toMatch(/[-–—]/);
    expect(SOURCES_SCREEN.removeDialogBody(3, 0, 0)).not.toContain("disclaimer");
  });
});
