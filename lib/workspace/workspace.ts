import { getStore, type Store } from "@/lib/db/store";
import { WORKSPACES, workspacePath } from "@/lib/db/paths";
import { deleteWorkspaceOriginals } from "@/lib/storage/blobStore";
import { WORKSPACE_ID_PATTERN, newWorkspaceId } from "./cookie";

export { WORKSPACE_COOKIE, WORKSPACE_ID_PATTERN, newWorkspaceId } from "./cookie";

export const SHOWCASE_ID = "showcase";
export const MAX_WORKSPACES = 200;
export const WORKSPACE_IDLE_DAYS = 7;

/** Held while Reset demo or Skip to published reloads the workspace (see lib/workspace/seed.ts). */
export type ReseedLease = { token: string; state: "initial" | "published"; by: string; startedAt: string };
export type WorkspaceDoc = { createdAt: string; lastSeenAt: string; reseeding?: ReseedLease | null };
export type WorkspaceResolution = { wsId: string; created: boolean; showcase: boolean };

export function isPresenter(wsId: string): boolean {
  return (process.env.PRESENTER_WORKSPACE_IDS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .includes(wsId);
}

/** The two committed demo states (spec 7.2). */
export type SeedState = "initial" | "published";

/** Copies a committed seed state into a workspace. Injected so this module stays free of seed data. */
export type Seeder = (wsId: string, state: SeedState, store: Store) => Promise<void>;

export type EnsureOptions = {
  /** When given, a new workspace is seeded with the initial state, and the showcase with the published one. */
  seed?: Seeder;
};

/**
 * Deletes workspaces idle for 7 days, except presenter workspaces and the showcase, with their uploaded files
 * (best effort; the bucket lifecycle removes any left after 30 days). Runs lazily whenever a workspace is
 * created (spec 7.3), so no scheduler is needed.
 */
export async function cleanupIdleWorkspaces(now: Date = new Date(), store: Store = getStore()): Promise<void> {
  const cutoff = new Date(now.getTime() - WORKSPACE_IDLE_DAYS * 86_400_000).toISOString();
  const all = await store.list<WorkspaceDoc>(WORKSPACES);
  for (const w of all) {
    if (w.id === SHOWCASE_ID || isPresenter(w.id)) continue;
    if ((w.lastSeenAt ?? w.createdAt) < cutoff) {
      await store.deleteCollectionTree(workspacePath(w.id));
      await deleteWorkspaceOriginals(w.id);
    }
  }
}

/** The shared showcase is seeded once, with the published state, the first time anyone lands in it. */
async function showcase(store: Store, now: Date, opts: EnsureOptions): Promise<WorkspaceResolution> {
  if (opts.seed && !(await store.get<WorkspaceDoc>(workspacePath(SHOWCASE_ID)))) {
    await opts.seed(SHOWCASE_ID, "published", store);
    const iso = now.toISOString();
    await store.set<WorkspaceDoc>(workspacePath(SHOWCASE_ID), { createdAt: iso, lastSeenAt: iso });
  }
  return { wsId: SHOWCASE_ID, created: false, showcase: true };
}

/**
 * Resolves the visitor's workspace from the ae_ws cookie value. A known id is kept (and marked as seen);
 * otherwise a workspace is created, after a lazy idle cleanup, and seeded before its document is written, so
 * a workspace document always means a seeded workspace. At the cap, visitors share the showcase.
 */
export async function ensureWorkspace(
  cookieWs: string | undefined,
  store: Store = getStore(),
  now: Date = new Date(),
  opts: EnsureOptions = {},
): Promise<WorkspaceResolution> {
  if (cookieWs === SHOWCASE_ID) return showcase(store, now, opts);

  if (cookieWs && WORKSPACE_ID_PATTERN.test(cookieWs)) {
    const path = workspacePath(cookieWs);
    // A workspace that is being reloaded keeps its document, so it counts as existing here and is never
    // seeded again. Only lastSeenAt is touched, so a reseed lease on the document is left alone.
    if (await store.get<WorkspaceDoc>(path)) {
      try {
        await store.update(path, { lastSeenAt: now.toISOString() });
        return { wsId: cookieWs, created: false, showcase: false };
      } catch (e) {
        // Only an idle cleanup deleting the document in between makes the workspace new again.
        if (await store.get<WorkspaceDoc>(path)) throw e;
      }
    }
  }

  await cleanupIdleWorkspaces(now, store);
  const active = (await store.list(WORKSPACES)).filter((w) => w.id !== SHOWCASE_ID).length;
  if (active >= MAX_WORKSPACES) return showcase(store, now, opts);

  // A well formed id from the cookie is reused so the proxy's id and the stored workspace match.
  const wsId = cookieWs && WORKSPACE_ID_PATTERN.test(cookieWs) ? cookieWs : newWorkspaceId();
  if (opts.seed) await opts.seed(wsId, "initial", store);
  const iso = now.toISOString();
  await store.set<WorkspaceDoc>(workspacePath(wsId), { createdAt: iso, lastSeenAt: iso });
  return { wsId, created: true, showcase: false };
}
