import type { Firestore } from "@google-cloud/firestore";
import { FirestoreStore } from "@/lib/db/firestoreStore";
import { BATCH_LIMIT } from "@/lib/db/store";

describe("FirestoreStore batched writes", () => {
  it("commits setMany in batches of at most 500, in order", async () => {
    const commits: string[][] = [];
    const db = {
      doc: (path: string) => ({ path }),
      batch: () => {
        const paths: string[] = [];
        return {
          set: (ref: { path: string }) => void paths.push(ref.path),
          commit: async () => void commits.push(paths),
        };
      },
    } as unknown as Firestore;
    const entries: [string, unknown][] = Array.from({ length: 1201 }, (_, i) => [`c/d${i}`, { i }]);
    await new FirestoreStore(db).setMany(entries);
    expect(commits.map((c) => c.length)).toEqual([BATCH_LIMIT, BATCH_LIMIT, 201]);
    expect(commits.flat()).toEqual(entries.map(([p]) => p));
  });

  it("reads several documents in one getAll call, in order", async () => {
    const calls: string[][] = [];
    const db = {
      doc: (path: string) => ({ path }),
      getAll: async (...refs: { path: string }[]) => {
        calls.push(refs.map((r) => r.path));
        return refs.map((r) => ({ exists: r.path !== "c/missing", data: () => ({ at: r.path }) }));
      },
    } as unknown as Firestore;
    const store = new FirestoreStore(db);
    expect(await store.getAll(["c/a", "c/missing", "c/b"])).toEqual([{ at: "c/a" }, null, { at: "c/b" }]);
    expect(calls).toEqual([["c/a", "c/missing", "c/b"]]);
    expect(await store.getAll([])).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it("passes order, projection, cursor, offset and limit to the query, and counts with an aggregation", async () => {
    const calls: unknown[][] = [];
    const query: Record<string, unknown> = {};
    for (const name of ["where", "orderBy", "select", "startAfter", "offset", "limit"]) {
      query[name] = (...args: unknown[]) => {
        calls.push([name, ...args]);
        return query;
      };
    }
    query.get = async () => ({ docs: [{ id: "t1", data: () => ({ question: "q" }) }] });
    query.count = () => ({ get: async () => ({ data: () => ({ count: 42 }) }) });
    const db = { collection: (path: string) => (calls.push(["collection", path]), query) } as unknown as Firestore;
    const store = new FirestoreStore(db);

    const rows = await store.list("w/a/traces", [], ["createdAt", "desc"], 25, { select: ["question", "createdAt"], offset: 50 });
    expect(rows).toEqual([{ question: "q", id: "t1" }]);
    expect(calls).toEqual([
      ["collection", "w/a/traces"],
      ["orderBy", "createdAt", "desc"],
      ["select", "question", "createdAt"],
      ["offset", 50],
      ["limit", 25],
    ]);

    calls.length = 0;
    await store.list("c", [], ["at", "asc"], 2, { startAfter: "2026" });
    expect(calls).toContainEqual(["startAfter", "2026"]);
    await expect(store.list("c", [], undefined, 2, { startAfter: "2026" })).rejects.toThrow("startAfter needs orderBy");

    calls.length = 0;
    expect(await store.count("w/a/traces", [["kb", "==", "p"]])).toBe(42);
    expect(calls).toEqual([["collection", "w/a/traces"], ["where", "kb", "==", "p"]]);

    // A plain list call sends nothing new.
    calls.length = 0;
    await store.list("c");
    expect(calls).toEqual([["collection", "c"]]);
  });

  it("deletes each subcollection and keeps the parent document", async () => {
    const deleted: string[] = [];
    const db = {
      doc: () => ({ listCollections: async () => [{ id: "units" }, { id: "audit" }] }),
      recursiveDelete: async (ref: { id: string }) => void deleted.push(ref.id),
    } as unknown as Firestore;
    await new FirestoreStore(db).deleteChildren("workspaces/a");
    expect(deleted).toEqual(["units", "audit"]);
  });
});
