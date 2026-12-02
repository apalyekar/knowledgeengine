import type { ListOptions, OrderBy, Store, TxStore, Where } from "./store";

type Doc = Record<string, unknown>;

function clone<T>(v: T): T {
  return structuredClone(v);
}

function getField(doc: unknown, field: string): unknown {
  let cur: unknown = doc;
  for (const part of field.split(".")) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Doc)[part];
  }
  return cur;
}

function setField(doc: Doc, field: string, value: unknown): void {
  const parts = field.split(".");
  let cur = doc;
  for (const part of parts.slice(0, -1)) {
    const next = cur[part];
    if (next === null || typeof next !== "object" || Array.isArray(next)) cur[part] = {};
    cur = cur[part] as Doc;
  }
  cur[parts[parts.length - 1]] = value;
}

/** A copy holding only the given fields, as Firestore select returns it. A field the document lacks is left out. */
function project(doc: Doc, fields: readonly string[]): Doc {
  const out: Doc = {};
  for (const field of fields) {
    const v = getField(doc, field);
    if (v !== undefined) setField(out, field, clone(v));
  }
  return out;
}

function matches(doc: unknown, where: Where): boolean {
  return where.every(([field, , value]) => {
    const actual = getField(doc, field);
    return actual === value || (actual === undefined && value === null);
  });
}

function compare(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a === undefined || a === null) return -1;
  if (b === undefined || b === null) return 1;
  return (a as number | string) < (b as number | string) ? -1 : 1;
}

function cosineDistance(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * (b[i] ?? 0);
    na += a[i] * a[i];
    nb += (b[i] ?? 0) * (b[i] ?? 0);
  }
  if (na === 0 || nb === 0) return 1;
  return 1 - dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/** The message Firestore throws when a transaction reads after it has written. */
export const READ_AFTER_WRITE = "Firestore transactions require all reads to be executed before all writes.";

/** In process store with the same semantics the app relies on from Firestore. This is the tested contract. */
export class MemoryStore implements Store {
  private docs = new Map<string, Doc>();
  /** Bumped on every write or delete of a path, for transaction conflict checks. */
  private versions = new Map<string, number>();

  private bump(path: string) {
    this.versions.set(path, (this.versions.get(path) ?? 0) + 1);
  }

  private version(path: string): number {
    return this.versions.get(path) ?? 0;
  }

  private applySet(path: string, data: unknown) {
    this.docs.set(path, clone(data) as Doc);
    this.bump(path);
  }

  private applyUpdate(path: string, patch: object) {
    const existing = this.docs.get(path);
    if (!existing) throw new Error(`Cannot update missing document ${path}`);
    const next = clone(existing);
    for (const [k, v] of Object.entries(patch)) setField(next, k, clone(v));
    this.docs.set(path, next);
    this.bump(path);
  }

  private applyDelete(path: string) {
    this.docs.delete(path);
    this.bump(path);
  }

  async get<T>(path: string): Promise<T | null> {
    const d = this.docs.get(path);
    return d ? (clone(d) as T) : null;
  }

  async getAll<T>(paths: string[]): Promise<(T | null)[]> {
    return paths.map((p) => {
      const d = this.docs.get(p);
      return d ? (clone(d) as T) : null;
    });
  }

  async set<T>(path: string, data: T): Promise<void> {
    this.applySet(path, data);
  }

  async update(path: string, patch: object): Promise<void> {
    this.applyUpdate(path, patch);
  }

  async delete(path: string): Promise<void> {
    this.applyDelete(path);
  }

  private inCollection(col: string): [string, Doc][] {
    const prefix = `${col}/`;
    const out: [string, Doc][] = [];
    for (const [path, doc] of this.docs) {
      if (path.startsWith(prefix) && !path.slice(prefix.length).includes("/")) out.push([path, doc]);
    }
    return out;
  }

  async list<T>(col: string, where: Where = [], orderBy?: OrderBy, limit?: number, options: ListOptions = {}): Promise<(T & { id: string })[]> {
    let rows = this.inCollection(col).filter(([, d]) => matches(d, where));
    if (orderBy) {
      const [field, dir] = orderBy;
      const sign = dir === "asc" ? 1 : -1;
      // Like Firestore, ordering by a field leaves out documents that do not have it.
      rows = rows
        .filter(([, d]) => getField(d, field) !== undefined)
        .sort(([pa, a], [pb, b]) => compare(getField(a, field), getField(b, field)) * sign || compare(pa, pb) * sign);
      if (options.startAfter !== undefined) rows = rows.filter(([, d]) => compare(getField(d, field), options.startAfter) * sign > 0);
    } else if (options.startAfter !== undefined) {
      throw new Error("startAfter needs orderBy");
    }
    if (options.offset) rows = rows.slice(options.offset);
    if (limit !== undefined) rows = rows.slice(0, limit);
    const select = options.select;
    return rows.map(([path, d]) => ({ ...(select ? project(d, select) : clone(d)), id: path.slice(col.length + 1) }) as T & { id: string });
  }

  async count(col: string, where: Where = []): Promise<number> {
    return this.inCollection(col).filter(([, d]) => matches(d, where)).length;
  }

  async findNearest<T>(col: string, field: string, vector: number[], where: Where, limit: number) {
    const scored: { doc: T & { id: string }; distance: number }[] = [];
    for (const [path, d] of this.inCollection(col)) {
      if (!matches(d, where)) continue;
      const v = getField(d, field);
      if (!Array.isArray(v) || v.length === 0) continue;
      scored.push({
        doc: { ...clone(d), id: path.slice(col.length + 1) } as T & { id: string },
        distance: cosineDistance(vector, v as number[]),
      });
    }
    return scored.sort((a, b) => a.distance - b.distance).slice(0, limit);
  }

  async runTransaction<R>(fn: (tx: TxStore) => Promise<R>): Promise<R> {
    const reads = new Map<string, number>();
    const writes: (() => void)[] = [];
    const tx: TxStore = {
      get: async <T>(path: string) => {
        // Firestore refuses any read once the transaction has buffered a write; match it so tests catch it.
        if (writes.length > 0) throw new Error(READ_AFTER_WRITE);
        if (!reads.has(path)) reads.set(path, this.version(path));
        return this.get<T>(path);
      },
      set: (path, data) => void writes.push(() => this.applySet(path, data)),
      update: (path, patch) => void writes.push(() => this.applyUpdate(path, patch)),
      delete: (path) => void writes.push(() => this.applyDelete(path)),
    };
    const result = await fn(tx);
    for (const [path, v] of reads) {
      if (this.version(path) !== v) throw new Error(`Transaction conflict on ${path}`);
    }
    for (const w of writes) w();
    return result;
  }

  async deleteChildren(path: string): Promise<void> {
    const prefix = `${path}/`;
    for (const key of [...this.docs.keys()]) if (key.startsWith(prefix)) this.applyDelete(key);
  }

  /** Applied synchronously, so readers never see part of a batch. */
  async setMany(entries: [string, unknown][]): Promise<void> {
    for (const [path, data] of entries) this.applySet(path, data);
  }

  async deleteCollectionTree(path: string): Promise<void> {
    const prefix = `${path}/`;
    for (const key of [...this.docs.keys()]) {
      if (key === path || key.startsWith(prefix)) this.applyDelete(key);
    }
  }
}

const GLOBAL_KEY = "__answerEngineMemoryStore";

/** One store per process, kept across Next dev module reloads. */
export function getMemoryStore(): MemoryStore {
  const g = globalThis as unknown as Record<string, MemoryStore | undefined>;
  return (g[GLOBAL_KEY] ??= new MemoryStore());
}
