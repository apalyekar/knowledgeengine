import { MemoryStore, READ_AFTER_WRITE } from "@/lib/db/memoryStore";

describe("MemoryStore", () => {
  it("sets many documents at once and deletes children while keeping the parent", async () => {
    const s = new MemoryStore();
    await s.setMany([
      ["workspaces/a", { createdAt: "x" }],
      ["workspaces/a/units/u1", { n: 1 }],
      ["workspaces/a/units/u1/versions/1", { n: 1 }],
      ["workspaces/ab/units/u2", { n: 2 }],
    ]);
    await s.deleteChildren("workspaces/a");
    expect(await s.get("workspaces/a")).toEqual({ createdAt: "x" });
    expect(await s.get("workspaces/a/units/u1")).toBeNull();
    expect(await s.get("workspaces/a/units/u1/versions/1")).toBeNull();
    expect(await s.get("workspaces/ab/units/u2")).toEqual({ n: 2 });
  });

  it("sets, gets, updates and deletes", async () => {
    const s = new MemoryStore();
    expect(await s.get("workspaces/a/units/u1")).toBeNull();
    await s.set("workspaces/a/units/u1", { title: "x", n: 1 });
    await s.update("workspaces/a/units/u1", { n: 2 });
    expect(await s.get("workspaces/a/units/u1")).toEqual({ title: "x", n: 2 });
    await s.delete("workspaces/a/units/u1");
    expect(await s.get("workspaces/a/units/u1")).toBeNull();
  });

  it("does not leak mutations of returned data", async () => {
    const s = new MemoryStore();
    await s.set("c/1", { a: { b: 1 } });
    const got = await s.get<{ a: { b: number } }>("c/1");
    got!.a.b = 9;
    expect((await s.get<{ a: { b: number } }>("c/1"))!.a.b).toBe(1);
  });

  it("lists with filters, order and limit, and does not mix collections", async () => {
    const s = new MemoryStore();
    await s.set("w/a/units/1", { kb: "p", n: 3 });
    await s.set("w/a/units/2", { kb: "p", n: 1 });
    await s.set("w/a/units/3", { kb: "m", n: 2 });
    await s.set("w/a/units/2/versions/1", { kb: "p", n: 0 });
    const r = await s.list<{ kb: string; n: number }>("w/a/units", [["kb", "==", "p"]], ["n", "asc"]);
    expect(r.map((d) => d.id)).toEqual(["2", "1"]);
    const d = await s.list<{ n: number }>("w/a/units", [], ["n", "desc"], 2);
    expect(d.map((x) => x.id)).toEqual(["1", "3"]);
  });

  describe("paged list options", () => {
    async function seeded() {
      const s = new MemoryStore();
      for (let i = 1; i <= 7; i++) await s.set(`c/d${i}`, { at: `2026-11-0${i}`, kb: i % 2 ? "p" : "m", big: { text: "x".repeat(10) }, meta: { a: i, b: "keep" } });
      await s.set("c/none", { kb: "p" });
      await s.set("c/d1/sub/x", { at: "2026-12-31" });
      return s;
    }

    it("orders like Firestore: documents without the field are left out, ties by id in the same direction", async () => {
      const s = await seeded();
      const desc = await s.list<{ at: string }>("c", [], ["at", "desc"]);
      expect(desc.map((d) => d.id)).toEqual(["d7", "d6", "d5", "d4", "d3", "d2", "d1"]);
      await s.set("c/e", { at: "2026-11-07" });
      expect((await s.list("c", [], ["at", "desc"], 3)).map((d) => d.id)).toEqual(["e", "d7", "d6"]);
      expect((await s.list("c", [], ["at", "asc"])).slice(-2).map((d) => d.id)).toEqual(["d7", "e"]);
      // Without an order, every document is listed as before.
      expect(await s.list("c")).toHaveLength(9);
    });

    it("reads a page with offset and limit, after filters", async () => {
      const s = await seeded();
      const page2 = await s.list("c", [["kb", "==", "p"]], ["at", "desc"], 2, { offset: 2 });
      expect(page2.map((d) => d.id)).toEqual(["d3", "d1"]);
      expect(await s.list("c", [], ["at", "desc"], 3, { offset: 6 })).toHaveLength(1);
      expect(await s.list("c", [], ["at", "desc"], 3, { offset: 20 })).toEqual([]);
    });

    it("starts after a cursor value in the order given, and needs an order for it", async () => {
      const s = await seeded();
      const next = await s.list("c", [], ["at", "desc"], 2, { startAfter: "2026-11-05" });
      expect(next.map((d) => d.id)).toEqual(["d4", "d3"]);
      const up = await s.list("c", [], ["at", "asc"], 2, { startAfter: "2026-11-05" });
      expect(up.map((d) => d.id)).toEqual(["d6", "d7"]);
      await expect(s.list("c", [], undefined, 2, { startAfter: "x" })).rejects.toThrow("startAfter needs orderBy");
    });

    it("returns only the selected fields, nested paths included, with the id", async () => {
      const s = await seeded();
      const [first] = await s.list<Record<string, unknown>>("c", [], ["at", "desc"], 1, { select: ["at", "meta.b", "missing"] });
      expect(first).toEqual({ id: "d7", at: "2026-11-07", meta: { b: "keep" } });
      // A projected copy does not share data with the store.
      (first.meta as { b: string }).b = "changed";
      expect(((await s.get<{ meta: { b: string } }>("c/d7"))!).meta.b).toBe("keep");
    });

    it("counts matching documents in one collection only", async () => {
      const s = await seeded();
      expect(await s.count("c")).toBe(8);
      expect(await s.count("c", [["kb", "==", "m"]])).toBe(3);
      expect(await s.count("empty")).toBe(0);
    });
  });

  it("filters on nested fields", async () => {
    const s = new MemoryStore();
    await s.set("c/1", { published: { version: 1 }, retrievable: true });
    const r = await s.list("c", [["published.version", "==", 1]]);
    expect(r).toHaveLength(1);
  });

  it("findNearest returns cosine nearest first and honors filters", async () => {
    const s = new MemoryStore();
    await s.set("c/a", { kb: "p", v: [1, 0, 0] });
    await s.set("c/b", { kb: "p", v: [0.9, 0.1, 0] });
    await s.set("c/c", { kb: "m", v: [1, 0, 0] });
    await s.set("c/d", { kb: "p", v: [0, 1, 0] });
    const r = await s.findNearest<{ kb: string }>("c", "v", [1, 0, 0], [["kb", "==", "p"]], 2);
    expect(r.map((x) => x.doc.id)).toEqual(["a", "b"]);
    expect(r[0].distance).toBeCloseTo(0);
    expect(r[1].distance).toBeGreaterThan(0);
  });

  it("findNearest reads nested vector fields and skips docs without one", async () => {
    const s = new MemoryStore();
    await s.set("c/a", { published: { embedding: [1, 0] } });
    await s.set("c/b", { published: null });
    const r = await s.findNearest("c", "published.embedding", [1, 0], [], 5);
    expect(r.map((x) => x.doc.id)).toEqual(["a"]);
  });

  it("transaction commits writes", async () => {
    const s = new MemoryStore();
    await s.set("c/1", { n: 1 });
    await s.runTransaction(async (tx) => {
      const d = await tx.get<{ n: number }>("c/1");
      tx.set("c/1", { n: d!.n + 1 });
    });
    expect(await s.get("c/1")).toEqual({ n: 2 });
  });

  it("transaction aborts on a conflicting write", async () => {
    const s = new MemoryStore();
    await s.set("c/1", { n: 1 });
    await expect(
      s.runTransaction(async (tx) => {
        await tx.get("c/1");
        await s.set("c/1", { n: 50 });
        tx.set("c/1", { n: 2 });
      }),
    ).rejects.toThrow(/conflict/i);
    expect(await s.get("c/1")).toEqual({ n: 50 });
  });

  it("refuses a read after a write inside a transaction, as Firestore does, and writes nothing", async () => {
    const s = new MemoryStore();
    await s.set("c/1", { n: 1 });
    await s.set("c/2", { n: 2 });
    await expect(
      s.runTransaction(async (tx) => {
        await tx.get("c/1");
        tx.update("c/1", { n: 10 });
        await tx.get("c/2");
      }),
    ).rejects.toThrow(READ_AFTER_WRITE);
    expect(READ_AFTER_WRITE).toBe("Firestore transactions require all reads to be executed before all writes.");
    expect(await s.get("c/1")).toEqual({ n: 1 });
  });

  it("allows any number of reads before the first write", async () => {
    const s = new MemoryStore();
    await s.set("c/1", { n: 1 });
    await s.set("c/2", { n: 2 });
    await s.runTransaction(async (tx) => {
      const a = await tx.get<{ n: number }>("c/1");
      const b = await tx.get<{ n: number }>("c/2");
      tx.set("c/3", { n: a!.n + b!.n });
      tx.delete("c/1");
    });
    expect(await s.get("c/3")).toEqual({ n: 3 });
    expect(await s.get("c/1")).toBeNull();
  });

  it("reads several documents at once, in order, with null for a missing one", async () => {
    const s = new MemoryStore();
    await s.set("c/1", { n: 1 });
    await s.set("c/2", { n: 2 });
    expect(await s.getAll(["c/2", "c/missing", "c/1"])).toEqual([{ n: 2 }, null, { n: 1 }]);
    expect(await s.getAll([])).toEqual([]);
  });

  it("deleteCollectionTree removes everything under a path only", async () => {
    const s = new MemoryStore();
    await s.set("workspaces/a", { x: 1 });
    await s.set("workspaces/a/units/1", { x: 1 });
    await s.set("workspaces/a/units/1/versions/1", { x: 1 });
    await s.set("workspaces/ab/units/1", { x: 1 });
    await s.deleteCollectionTree("workspaces/a");
    expect(await s.get("workspaces/a/units/1/versions/1")).toBeNull();
    expect(await s.get("workspaces/a")).toBeNull();
    expect(await s.get("workspaces/ab/units/1")).not.toBeNull();
  });
});
