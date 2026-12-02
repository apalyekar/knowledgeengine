import "server-only";
import { getFirestoreStore } from "./firestoreStore";
import { getMemoryStore } from "./memoryStore";

/** Firestore's limit on operations in one batched write. */
export const BATCH_LIMIT = 500;

export type Where = [string, "==", unknown][];
export type OrderBy = [string, "asc" | "desc"];

/**
 * Optional parts of a list query, for screens that page through collections that grow without bound. Every
 * part is optional, so a call without them reads whole documents as before.
 */
export type ListOptions = {
  /** Read only these fields (Firestore select; dotted paths allowed). A field a document lacks is left out. The id is always returned. */
  select?: readonly string[];
  /** Skip this many matching documents after ordering (Firestore offset; skipped documents still count as reads). */
  offset?: number;
  /** Start after documents whose orderBy field equals this value, in the order given (Firestore startAfter). Needs orderBy. */
  startAfter?: unknown;
};

/** Writes inside a transaction are buffered and applied at commit. Reads are checked for conflicts, and every read must come before the first write, as Firestore requires. */
export interface TxStore {
  get<T>(path: string): Promise<T | null>;
  set<T>(path: string, data: T): void;
  update(path: string, patch: object): void;
  delete(path: string): void;
}

export interface Store {
  get<T>(path: string): Promise<T | null>;
  /** Reads several documents in one round trip, in the order given; a missing document is null. */
  getAll<T>(paths: string[]): Promise<(T | null)[]>;
  set<T>(path: string, data: T): Promise<void>;
  update(path: string, patch: object): Promise<void>;
  delete(path: string): Promise<void>;
  /**
   * Documents in a collection. With `orderBy`, documents that lack the field are left out and ties go by document
   * id in the same direction, as in Firestore (the memory store follows this too since paging was added).
   */
  list<T>(col: string, where?: Where, orderBy?: OrderBy, limit?: number, options?: ListOptions): Promise<(T & { id: string })[]>;
  /** How many documents match, without reading them (Firestore count aggregation). */
  count(col: string, where?: Where): Promise<number>;
  /** Cosine distance (1 minus similarity), nearest first. */
  findNearest<T>(
    col: string,
    field: string,
    vector: number[],
    where: Where,
    limit: number,
  ): Promise<{ doc: T & { id: string }; distance: number }[]>;
  runTransaction<R>(fn: (tx: TxStore) => Promise<R>): Promise<R>;
  /** Deletes the document at `path` and every document below it. */
  deleteCollectionTree(path: string): Promise<void>;
  /** Deletes every document below `path` and keeps the document at `path` itself. */
  deleteChildren(path: string): Promise<void>;
  /**
   * Sets many documents in batched writes. Each batch of at most BATCH_LIMIT documents is atomic; a list
   * longer than that commits in several batches, in order.
   */
  setMany(entries: [path: string, data: unknown][]): Promise<void>;
}

/** Memory when STORE=memory or no GCP project is configured, Firestore otherwise. */
export function getStore(): Store {
  if (process.env.STORE === "memory" || !process.env.GCP_PROJECT_ID) return getMemoryStore();
  return getFirestoreStore();
}
