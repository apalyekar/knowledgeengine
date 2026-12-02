import { ws } from "@/lib/db/paths";
import { getStore } from "@/lib/db/store";
import type { Edge, Unit } from "@/lib/domain/schemas";
import { normalizeReviewSettings, type ReviewSettings } from "@/lib/settings/reviewRules";
import { readContentGeneration } from "./generation";

export type UnitWithId = Unit & { id: string };
/**
 * `offline`: published pieces taken offline (not retrievable); only used to withhold answers that need them.
 * `review`: the workspace's review date rules when the snapshot was loaded (a saved change bumps the content
 * generation, so it reloads). The rules are applied per read with the current time (see reviewServing.ts).
 */
export type Snapshot = { units: UnitWithId[]; edges: Edge[]; offline?: UnitWithId[]; review?: ReviewSettings };

export const CACHE_TTL_MS = 60_000;
/** Workspaces whose snapshot one instance holds at most; the least recently used is dropped first. */
export const MAX_CACHED_WORKSPACES = 100;

/** `token` is the content generation the snapshot was loaded under; null when it could not be read. */
type Entry = { at: number; token: string | null; snapshot: Promise<Snapshot> };
const cache = new Map<string, Entry>();

/**
 * Forgets the workspace's cached units and edges on this instance. Called alongside every content generation
 * bump, so this instance does not even wait for the next generation read.
 */
export function invalidateRetrievalCache(wsId: string): void {
  cache.delete(wsId);
}

/** Drops expired entries, then the least recently used ones, so the cache stays bounded. */
function sweep(now: number): void {
  for (const [id, e] of cache) if (now - e.at >= CACHE_TTL_MS) cache.delete(id);
  while (cache.size >= MAX_CACHED_WORKSPACES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/** For tests: how many workspaces are cached. */
export function cachedWorkspaceCount(): number {
  return cache.size;
}

/**
 * Every retrievable unit with a published copy, and every edge, cached per workspace for up to 60 seconds. The
 * workspace's content generation is read first (one document): a cached snapshot from another generation is
 * stale and reloaded, so a piece taken offline, retired or removed on any instance stops being served at once.
 */
export async function loadSnapshot(wsId: string, now: number = Date.now()): Promise<Snapshot> {
  let token: string | null;
  try {
    token = await readContentGeneration(wsId);
  } catch {
    // Without the generation the cache cannot be trusted: load fresh and do not reuse it.
    token = null;
  }
  const hit = cache.get(wsId);
  if (hit && token !== null && hit.token === token && now - hit.at < CACHE_TTL_MS) {
    // Most recently used goes last, so eviction drops the least recently used.
    cache.delete(wsId);
    cache.set(wsId, hit);
    return hit.snapshot;
  }
  const store = getStore();
  const snapshot = Promise.all([
    store.list<Unit>(ws(wsId).units(), [["retrievable", "==", true]]),
    store.list<Edge>(ws(wsId).edges()),
    store.list<Unit>(ws(wsId).units()),
    // Best effort: without the rules the defaults apply here (nothing stops early), and the final serving check,
    // which reads them fresh, still fails closed for everything but the policy routed pieces.
    store.get<unknown>(ws(wsId).reviewSettings()).catch(() => null),
  ]).then(([units, edges, all, review]) => ({
    units: units.filter((u) => u.retrievable && u.published !== null && !u.offline),
    edges,
    // Whatever the working status: an offline piece that is being edited, or has a drift proposal, is still
    // offline and still required where it applies.
    offline: all.filter((u) => !!u.offline && u.published !== null && u.status !== "retired"),
    review: normalizeReviewSettings(review),
  }));
  const entry: Entry = { at: now, token, snapshot };
  cache.delete(wsId);
  sweep(now);
  cache.set(wsId, entry);
  // A failed load is not kept. An invalidation during the load removes the entry, so it is never served.
  snapshot.catch(() => {
    if (cache.get(wsId) === entry) cache.delete(wsId);
  });
  return snapshot;
}
