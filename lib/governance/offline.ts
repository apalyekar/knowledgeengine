import { HttpError } from "@/lib/auth/guard";
import { can } from "@/lib/auth/permissions";
import type { Role } from "@/lib/auth/personas";
import { OFFLINE_COPY } from "@/lib/copy/offline";
import { ws } from "@/lib/db/paths";
import { getStore, type TxStore } from "@/lib/db/store";
import type { Unit } from "@/lib/domain/schemas";
import { invalidateRetrievalCache } from "@/lib/retrieval/cache";
import { bumpContentGeneration } from "@/lib/retrieval/generation";
import { AUDIT_ACTIONS, audit, auditDenied } from "./audit";
import { assertPersona, contentHashOf, governedTransaction, nowIso, type Actor } from "./common";
import { STAGE_ACTION, requiredStages } from "./reviews";

/** A reason of at least this many characters is required, so the audit explains why. */
export const MIN_OFFLINE_REASON = 10;
export const MAX_OFFLINE_REASON = 500;

type UnitRow = Unit & { id: string };
type OfflineFields = Pick<Unit, "type" | "regulatedClass">;

/**
 * Who may take a piece offline or bring it back: the role of the final approval stage on its path (Reviewer for
 * general pieces, Clinical for clinical articles and tasks, Legal for legal pieces and every script, including
 * clinical scripts, whose path ends with Legal), and the Admin. One person is enough.
 */
export function canChangeOnline(role: Role, unit: OfflineFields): boolean {
  if (role === "admin" || role === "owner") return true;
  const last = requiredStages(unit).at(-1)!;
  return can(role, STAGE_ACTION[last]);
}

/** The published copy's identity: its version and content, so a change while offline is noticed. */
export function publishedHash(p: NonNullable<Unit["published"]>): string {
  return `${p.version}:${contentHashOf(p)}`;
}

/** The piece and its other language variant (published, not retired), which go offline and online together. */
async function targets(wsId: string, unit: UnitRow): Promise<UnitRow[]> {
  const all = await getStore().list<UnitRow>(ws(wsId).units(), [["variantGroupId", "==", unit.variantGroupId]]);
  const variants = all.filter((u) => u.id !== unit.id && u.published !== null && u.status !== "retired");
  return [unit, ...variants];
}

/** Reads every piece of the group inside the transaction, before any write. */
async function readGroup(tx: TxStore, p: ReturnType<typeof ws>, group: UnitRow[]): Promise<[UnitRow, Unit | null][]> {
  const out: [UnitRow, Unit | null][] = [];
  for (const t of group) out.push([t, await tx.get<Unit>(p.unit(t.id))]);
  return out;
}

async function loadForChange(wsId: string, actor: Actor, unitId: string, action: string): Promise<UnitRow> {
  assertPersona(actor);
  const unit = await getStore().get<Unit>(ws(wsId).unit(unitId));
  if (!unit) throw new HttpError(404, OFFLINE_COPY.notFound);
  if (!canChangeOnline(actor.role, unit)) {
    await auditDenied(wsId, actor, action, { type: "unit", id: unitId });
    throw new HttpError(403, OFFLINE_COPY.notAllowed);
  }
  return { ...unit, id: unitId };
}

export type OfflineResult = { changed: string[]; unchanged: string[]; already: boolean };

/**
 * Takes a published piece offline at once, with its other language variant: answers stop using them (not
 * retrievable; the retrieval cache is cleared, and vector search and graph expansion read only retrievable
 * pieces). Status, versions and history are untouched; the reason is recorded and audited. Running it again
 * changes nothing.
 */
export async function takeOffline(wsId: string, actor: Actor, unitId: string, reason: string): Promise<OfflineResult> {
  const why = (reason ?? "").trim();
  if (why.length < MIN_OFFLINE_REASON) throw new HttpError(400, OFFLINE_COPY.reasonTooShort(MIN_OFFLINE_REASON));
  if (why.length > MAX_OFFLINE_REASON) throw new HttpError(400, OFFLINE_COPY.reasonTooLong(MAX_OFFLINE_REASON));
  const unit = await loadForChange(wsId, actor, unitId, "takeOffline");
  if (unit.status === "retired") throw new HttpError(409, OFFLINE_COPY.retired);
  if (!unit.published) throw new HttpError(409, OFFLINE_COPY.notPublished);
  const group = await targets(wsId, unit);
  const p = ws(wsId);
  const changed = await governedTransaction(wsId, actor, { type: "unit", id: unitId }, async (tx) => {
    const done: string[] = [];
    const at = nowIso();
    // Every read comes before the first write, as Firestore requires.
    const current = await readGroup(tx, p, group);
    for (const [t, cur] of current) {
      if (!cur || !cur.published || cur.status === "retired" || cur.offline) continue;
      tx.update(p.unit(t.id), {
        retrievable: false,
        offline: {
          at,
          by: actor.personaId,
          role: actor.role,
          reason: why,
          publishedVersion: cur.published.version,
          publishedHash: publishedHash(cur.published),
        },
        updatedAt: at,
      });
      done.push(t.id);
    }
    if (done.length) bumpContentGeneration(tx, wsId);
    return done;
  });
  if (changed.length === 0) return { changed: [], unchanged: [], already: true };
  invalidateRetrievalCache(wsId);
  await audit(wsId, {
    actorId: actor.personaId,
    actorRole: actor.role,
    action: AUDIT_ACTIONS.unit_taken_offline,
    targetType: "unit",
    targetId: unitId,
    before: { retrievable: unit.retrievable },
    after: { offline: true, reason: why, units: changed },
  });
  return { changed, unchanged: [], already: false };
}

/**
 * Brings an offline piece back, with its offline variant. A piece whose published copy is the one taken
 * offline, with no newer working version, goes straight back to serving; its serving state (including a drift
 * Stale flag) is kept. A piece that changed must be approved and published through review instead (409 for the
 * requested piece; a changed variant stays offline and is reported). Running it again changes nothing.
 */
export async function bringOnline(wsId: string, actor: Actor, unitId: string): Promise<OfflineResult> {
  const unit = await loadForChange(wsId, actor, unitId, "bringOnline");
  if (unit.status === "retired") throw new HttpError(409, OFFLINE_COPY.retired);
  // The pair comes back together: a piece that is already online (for example after its new version was
  // published) still brings back its offline variant.
  const group = await targets(wsId, unit);
  if (!unit.offline && !group.some((u) => u.offline)) return { changed: [], unchanged: [], already: true };
  const p = ws(wsId);
  const result = await governedTransaction(wsId, actor, { type: "unit", id: unitId }, async (tx) => {
    const done: string[] = [];
    const kept: string[] = [];
    const at = nowIso();
    const current = await readGroup(tx, p, group);
    for (const [t, cur] of current) {
      if (!cur?.offline) continue;
      const same =
        cur.status === "approved" &&
        !!cur.published &&
        cur.published.version === cur.version &&
        cur.published.version === cur.offline.publishedVersion &&
        publishedHash(cur.published) === cur.offline.publishedHash;
      if (!same) {
        if (t.id === unitId) throw new HttpError(409, OFFLINE_COPY.changed);
        kept.push(t.id);
        continue;
      }
      tx.update(p.unit(t.id), { retrievable: true, offline: null, updatedAt: at });
      done.push(t.id);
    }
    if (done.length) bumpContentGeneration(tx, wsId);
    return { done, kept };
  });
  invalidateRetrievalCache(wsId);
  await audit(wsId, {
    actorId: actor.personaId,
    actorRole: actor.role,
    action: AUDIT_ACTIONS.unit_back_online,
    targetType: "unit",
    targetId: unitId,
    before: { offline: true, reason: (unit.offline ?? group.find((u) => u.offline)?.offline)?.reason ?? "" },
    after: { offline: false, units: result.done, stillOffline: result.kept },
  });
  return { changed: result.done, unchanged: result.kept, already: false };
}
