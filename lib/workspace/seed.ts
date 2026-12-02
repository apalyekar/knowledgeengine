import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { shouldUseFakes } from "@/lib/ai/ai";
import { fakeEmbedding } from "@/lib/ai/fakeAi";
import { HttpError } from "@/lib/auth/guard";
import { unitText } from "@/lib/checks/text";
import { INGEST_COPY } from "@/lib/copy/ingest";
import { WORKSPACE_COPY } from "@/lib/copy/shell";
import { workspacePath } from "@/lib/db/paths";
import { getStore, type Store } from "@/lib/db/store";
import type { Gap, Unit } from "@/lib/domain/schemas";
import { AUDIT_ACTIONS, audit } from "@/lib/governance/audit";
import { assertPersona, ensureCan, type Actor } from "@/lib/governance/common";
import { invalidateRetrievalCache } from "@/lib/retrieval/cache";
import { bumpContentGeneration } from "@/lib/retrieval/generation";
import { invalidateRiskPolicyCache } from "@/lib/risk/policy";
import { deleteWorkspaceOriginals } from "@/lib/storage/blobStore";
import { SHOWCASE_ID, type ReseedLease, type SeedState, type WorkspaceDoc } from "./workspace";

export type { SeedState } from "./workspace";

/** What scripts/generate-seed.ts writes to seed/generated/{state}.json. */
export type SeedMeta = {
  state: SeedState;
  generatedAt: string;
  models: Record<string, string | number>;
  counts: Record<string, number>;
};
/** `docs` maps a path relative to the workspace root (for example `units/u_x`) to the document. */
export type SeedFile = { meta: SeedMeta; docs: Record<string, unknown> };

const SEED_DIR = path.join(process.cwd(), "seed", "generated");
/**
 * A reload that has not finished within this time is treated as abandoned (for example the instance stopped),
 * so a later Reset or Skip may take over and reseed. A reload takes a few seconds.
 */
export const RESEED_LEASE_MS = 120_000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

const cache = new Map<SeedState, Promise<SeedFile>>();

/** Reads and parses a committed seed state once per process. */
export function loadSeed(state: SeedState): Promise<SeedFile> {
  let hit = cache.get(state);
  if (!hit) {
    hit = fs.readFile(path.join(SEED_DIR, `${state}.json`), "utf8").then((raw) => JSON.parse(raw) as SeedFile);
    hit.catch(() => cache.delete(state));
    cache.set(state, hit);
  }
  return hit;
}

/**
 * Moves every timestamp by the time since generation, so a seeded workspace looks freshly made: review dates
 * stay in the future and the order of events is kept. Hashes and other strings are untouched.
 */
function rebase(value: unknown, offsetMs: number): unknown {
  if (typeof value === "string") {
    return ISO_DATE.test(value) ? new Date(Date.parse(value) + offsetMs).toISOString() : value;
  }
  if (Array.isArray(value)) {
    return typeof value[0] === "number" ? value.slice() : value.map((v) => rebase(v, offsetMs));
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, rebase(v, offsetMs)]));
  }
  return value;
}

const isUnitPath = (rel: string) => /^units\/[^/]+$/.test(rel);
const isGapPath = (rel: string) => /^gaps\/[^/]+$/.test(rel);
const isTracePath = (rel: string) => /^traces\/[^/]+$/.test(rel);

/**
 * The seed holds real Vertex embeddings. With fake AI (tests and local work) queries are embedded by the fake
 * embedder, so units get fake vectors too, computed here directly so seeding is never charged as AI usage.
 */
function localEmbeddings(unit: Unit): Unit {
  return {
    ...unit,
    draftEmbedding: unit.draftEmbedding ? fakeEmbedding(unitText(unit)) : null,
    published: unit.published ? { ...unit.published, embedding: fakeEmbedding(unit.published.searchText) } : null,
    embeddingModel: "fake-embedding",
  };
}

/**
 * Copies a committed seed state into a workspace (spec 7.2, 9.5) with batched writes. Makes no AI calls:
 * embeddings and model outputs were computed when the seed was generated. Writes over existing documents at the
 * same paths but removes nothing, so reset and skip ahead clear the workspace first. Each batch of up to 500
 * documents is atomic; a seed of a few hundred documents takes one or two batches, so it is not atomic as a
 * whole, and reset and skip ahead hold a lease while it runs (see reseed).
 */
export async function seedWorkspace(
  wsId: string,
  state: SeedState,
  store: Store = getStore(),
  now: Date = new Date(),
): Promise<void> {
  const seed = await loadSeed(state);
  const offset = now.getTime() - Date.parse(seed.meta.generatedAt);
  const fake = shouldUseFakes();
  const root = workspacePath(wsId);
  const entries = Object.entries(seed.docs).map(([rel, doc]): [string, unknown] => {
    let data = rebase(doc, offset);
    if (fake && isUnitPath(rel)) data = localEmbeddings(data as Unit);
    // Sample gaps join new declined questions by embedding, so with fake AI they get fake vectors too.
    if (fake && isGapPath(rel)) {
      const gap = data as Gap;
      data = { ...gap, ...(gap.embedding ? { embedding: fakeEmbedding(gap.questionScrubbed) } : {}) };
    }
    // Sample traces were recorded in a scratch workspace; they name the workspace they are loaded into.
    if (isTracePath(rel)) data = { ...(data as Record<string, unknown>), workspaceId: wsId };
    return [`${root}/${rel}`, data];
  });
  await store.setMany(entries);
  // A reseed's new content replaces whatever every instance cached.
  await bumpContentGeneration(store, wsId);
  invalidateRetrievalCache(wsId);
  invalidateRiskPolicyCache(wsId);
}

const isConflict = (e: unknown) => /conflict|aborted|contention/i.test(String(e));

/** Runs a store transaction, retrying a lost race (each retry rereads). Other errors surface at once. */
async function retried(store: Store, fn: Parameters<Store["runTransaction"]>[0]): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await store.runTransaction(fn);
      return;
    } catch (e) {
      if (e instanceof HttpError || attempt >= 4 || !isConflict(e)) throw e;
    }
  }
}

/**
 * Takes the workspace's reseed lease in a transaction. A second Reset or Skip while one runs gets a 409, so two
 * reloads never interleave. A lease older than RESEED_LEASE_MS is taken over.
 */
function acquireLease(store: Store, wsId: string, lease: ReseedLease): Promise<void> {
  const path = workspacePath(wsId);
  return retried(store, async (tx) => {
    const doc = await tx.get<WorkspaceDoc>(path);
    const held = doc?.reseeding;
    if (held && Date.parse(lease.startedAt) - Date.parse(held.startedAt) < RESEED_LEASE_MS) {
      throw new HttpError(409, WORKSPACE_COPY.reloading);
    }
    const next: WorkspaceDoc = { createdAt: doc?.createdAt ?? lease.startedAt, lastSeenAt: lease.startedAt, reseeding: lease };
    tx.set(path, next);
  });
}

/** Clears the lease if it is still ours. A lease taken over after expiry belongs to the newer reload. */
function releaseLease(store: Store, wsId: string, token: string): Promise<void> {
  const path = workspacePath(wsId);
  return retried(store, async (tx) => {
    const doc = await tx.get<WorkspaceDoc>(path);
    if (doc?.reseeding?.token === token) tx.update(path, { reseeding: null, lastSeenAt: new Date().toISOString() });
  });
}

/**
 * Deletes the workspace's data and loads a seed state, then writes `event` to the fresh audit log. The workspace
 * document stays in place the whole time with a lease on it, so a request arriving mid reload still sees an
 * existing workspace (never a new one to seed, never a reason to send the visitor to the showcase), and a second
 * reload is refused with a 409. A partial seed is recoverable, not invisible: if the instance stops mid reload,
 * the lease stays on the document until it expires, and the next Reset or Skip takes over and reseeds completely.
 */
async function reseed(wsId: string, state: SeedState, actor: Actor, event: () => Promise<void>): Promise<void> {
  if (wsId === SHOWCASE_ID) throw new HttpError(403, INGEST_COPY.showcase);
  const store = getStore();
  const lease: ReseedLease = { token: randomUUID(), state, by: actor.personaId, startedAt: new Date().toISOString() };
  await acquireLease(store, wsId, lease);
  try {
    await store.deleteChildren(workspacePath(wsId));
    // Uploaded originals go too. Best effort and logged: a failure never stops the reset.
    await deleteWorkspaceOriginals(wsId);
    await bumpContentGeneration(store, wsId);
    invalidateRetrievalCache(wsId);
    invalidateRiskPolicyCache(wsId);
    await seedWorkspace(wsId, state, store);
    await event();
  } finally {
    await releaseLease(store, wsId, lease.token);
  }
}

/** Admin "Reset demo" (spec 7.3): deletes the workspace's data and reseeds the initial state. */
export async function resetWorkspace(wsId: string, actor: Actor): Promise<void> {
  assertPersona(actor);
  await ensureCan(wsId, actor, "resetWorkspace", { type: "workspace", id: wsId });
  await reseed(wsId, "initial", actor, () =>
    audit(wsId, {
    actorId: actor.personaId,
    actorRole: actor.role,
      action: AUDIT_ACTIONS.workspace_reset,
      targetType: "workspace",
      targetId: wsId,
      before: null,
      after: { state: "initial" },
    }),
  );
}

/**
 * "Skip to published" (spec 7.2): reseeds the state in which the Rx explainer is ingested, reviewed, merged and
 * published. It copies committed data, so the log records one "Demo state loaded" event and no approvals.
 */
export async function skipToPublished(wsId: string, actor: Actor): Promise<void> {
  assertPersona(actor);
  await reseed(wsId, "published", actor, () =>
    audit(wsId, {
    actorId: actor.personaId,
    actorRole: actor.role,
      action: AUDIT_ACTIONS.demo_state_loaded,
      targetType: "workspace",
      targetId: wsId,
      before: null,
      after: { state: "published" },
    }),
  );
}
