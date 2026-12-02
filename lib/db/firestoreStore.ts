import { FieldValue, Firestore, VectorValue, type Query } from "@google-cloud/firestore";
import { BATCH_LIMIT, type ListOptions, type OrderBy, type Store, type TxStore, type Where } from "./store";

const EMBEDDING_DIMENSIONS = 768;

/** Domain types hold embeddings as number[]; Firestore needs vector values on write. */
function toFirestore(value: unknown): unknown {
  if (Array.isArray(value)) {
    if (value.length === EMBEDDING_DIMENSIONS && value.every((n) => typeof n === "number")) {
      return FieldValue.vector(value as number[]);
    }
    return value.map(toFirestore);
  }
  if (value !== null && typeof value === "object" && !(value instanceof VectorValue) && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, toFirestore(v)]));
  }
  return value;
}

function fromFirestore<T>(value: unknown): T {
  if (value instanceof VectorValue) return value.toArray() as T;
  if (Array.isArray(value)) return value.map((v) => fromFirestore(v)) as T;
  if (value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fromFirestore(v)])) as T;
  }
  return value as T;
}

function filtered(col: FirebaseFirestore.CollectionReference | Query, where: Where): Query {
  return where.reduce<Query>((q, [field, op, value]) => q.where(field, op, value), col);
}

export class FirestoreStore implements Store {
  constructor(private readonly db: Firestore) {}

  async get<T>(path: string): Promise<T | null> {
    const snap = await this.db.doc(path).get();
    return snap.exists ? fromFirestore<T>(snap.data()) : null;
  }

  async getAll<T>(paths: string[]): Promise<(T | null)[]> {
    if (paths.length === 0) return [];
    const snaps = await this.db.getAll(...paths.map((p) => this.db.doc(p)));
    return snaps.map((s) => (s.exists ? fromFirestore<T>(s.data()) : null));
  }

  async set<T>(path: string, data: T): Promise<void> {
    await this.db.doc(path).set(toFirestore(data) as FirebaseFirestore.DocumentData);
  }

  async update(path: string, patch: object): Promise<void> {
    await this.db.doc(path).update(toFirestore(patch) as FirebaseFirestore.UpdateData<FirebaseFirestore.DocumentData>);
  }

  async delete(path: string): Promise<void> {
    await this.db.doc(path).delete();
  }

  async list<T>(col: string, where: Where = [], orderBy?: OrderBy, limit?: number, options: ListOptions = {}) {
    let q = filtered(this.db.collection(col), where);
    if (orderBy) q = q.orderBy(orderBy[0], orderBy[1]);
    else if (options.startAfter !== undefined) throw new Error("startAfter needs orderBy");
    if (options.select) q = q.select(...options.select);
    if (options.startAfter !== undefined) q = q.startAfter(options.startAfter);
    if (options.offset) q = q.offset(options.offset);
    if (limit !== undefined) q = q.limit(limit);
    const snap = await q.get();
    return snap.docs.map((d) => ({ ...fromFirestore<T>(d.data()), id: d.id }));
  }

  async count(col: string, where: Where = []): Promise<number> {
    const snap = await filtered(this.db.collection(col), where).count().get();
    return snap.data().count;
  }

  async findNearest<T>(col: string, field: string, vector: number[], where: Where, limit: number) {
    const q = filtered(this.db.collection(col), where).findNearest({
      vectorField: field,
      queryVector: vector,
      limit,
      distanceMeasure: "COSINE",
      distanceResultField: "__distance",
    });
    const snap = await q.get();
    return snap.docs.map((d) => {
      const { __distance, ...rest } = d.data() as Record<string, unknown>;
      return { doc: { ...fromFirestore<T>(rest), id: d.id }, distance: Number(__distance) };
    });
  }

  runTransaction<R>(fn: (tx: TxStore) => Promise<R>): Promise<R> {
    return this.db.runTransaction(async (t) => {
      const tx: TxStore = {
        get: async <T>(path: string) => {
          const snap = await t.get(this.db.doc(path));
          return snap.exists ? fromFirestore<T>(snap.data()) : null;
        },
        set: (path, data) => void t.set(this.db.doc(path), toFirestore(data) as FirebaseFirestore.DocumentData),
        update: (path, patch) =>
          void t.update(this.db.doc(path), toFirestore(patch) as FirebaseFirestore.UpdateData<FirebaseFirestore.DocumentData>),
        delete: (path) => void t.delete(this.db.doc(path)),
      };
      return fn(tx);
    });
  }

  async deleteChildren(path: string): Promise<void> {
    for (const col of await this.db.doc(path).listCollections()) await this.db.recursiveDelete(col);
  }

  async setMany(entries: [string, unknown][]): Promise<void> {
    for (let i = 0; i < entries.length; i += BATCH_LIMIT) {
      const batch = this.db.batch();
      for (const [path, data] of entries.slice(i, i + BATCH_LIMIT)) {
        batch.set(this.db.doc(path), toFirestore(data) as FirebaseFirestore.DocumentData);
      }
      await batch.commit();
    }
  }

  async deleteCollectionTree(path: string): Promise<void> {
    // recursiveDelete handles subcollections of a document; delete the document itself afterwards.
    await this.db.recursiveDelete(this.db.doc(path));
  }
}

const GLOBAL_KEY = "__answerEngineFirestoreStore";

export function getFirestoreStore(): FirestoreStore {
  const g = globalThis as unknown as Record<string, FirestoreStore | undefined>;
  return (g[GLOBAL_KEY] ??= new FirestoreStore(new Firestore({ projectId: process.env.GCP_PROJECT_ID })));
}
