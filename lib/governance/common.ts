import { createHash } from "node:crypto";
import { HttpError } from "@/lib/auth/guard";
import { can, roleForAction, type Action } from "@/lib/auth/permissions";
import { personaById, type Role } from "@/lib/auth/personas";
import { GOVERNANCE_COPY } from "@/lib/copy/governance";
import { ws } from "@/lib/db/paths";
import { getStore, type TxStore } from "@/lib/db/store";
import type { Unit } from "@/lib/domain/schemas";
import { auditDenied } from "./audit";

/** The person acting. A signed in Session fits this shape. */
export type Actor = { personaId: string; role: Role };
export type UnitWithId = Unit & { id: string };

/** Thrown inside a transaction when a rule refuses the actor; turned into an audited 403 outside it. */
export class Denied extends Error {
  constructor(
    readonly attempted: string,
    message: string = GOVERNANCE_COPY.notAllowed,
  ) {
    super(message);
    this.name = "Denied";
  }
}

/**
 * Only a known demo persona, acting in that persona's own role, may take a governance action. The AI
 * pipeline has no persona, so it can never submit, approve, publish or merge.
 */
export function assertPersona(actor: Actor): void {
  const persona = personaById(actor.personaId);
  if (!persona || persona.role !== actor.role) throw new HttpError(403, GOVERNANCE_COPY.notAllowed);
}

/**
 * The role an audit entry names for an action: the actor's own role, or for the owner (who holds every
 * permission) the role whose permission the action uses.
 */
export function auditRole(actor: Actor, action: Action): Role {
  return actor.role === "owner" ? (roleForAction(action) ?? actor.role) : actor.role;
}

/** Refuses with an audited 403 unless the actor's role may take the action. */
export async function ensureCan(wsId: string, actor: Actor, action: Action, target: { type: string; id: string }) {
  if (can(actor.role, action)) return;
  await auditDenied(wsId, actor, action, target);
  throw new HttpError(403, GOVERNANCE_COPY.notAllowed);
}

/**
 * Runs a store transaction and retries a lost race, as Firestore does on contention. Each retry rereads, so
 * a decision that won the race is seen and reported by the rules inside `fn`. A Denied rule becomes an
 * audited 403.
 */
export async function governedTransaction<R>(
  wsId: string,
  actor: Actor,
  target: { type: string; id: string },
  fn: (tx: TxStore) => Promise<R>,
): Promise<R> {
  const store = getStore();
  for (let attempt = 0; ; attempt++) {
    try {
      return await store.runTransaction(fn);
    } catch (e) {
      if (e instanceof Denied) {
        await auditDenied(wsId, actor, e.attempted, target);
        throw new HttpError(403, e.message);
      }
      if (e instanceof HttpError || attempt >= 4 || !/conflict|aborted|contention/i.test(String(e))) throw e;
    }
  }
}

export async function loadUnit(wsId: string, unitId: string): Promise<UnitWithId> {
  const unit = await getStore().get<Unit>(ws(wsId).unit(unitId));
  if (!unit) throw new HttpError(404, GOVERNANCE_COPY.notFound);
  return { ...unit, id: unitId };
}

/** Same content hash the extraction step uses: title, summary and body. */
export function contentHashOf(u: Pick<Unit, "title" | "summary" | "body">): string {
  return createHash("sha256").update(JSON.stringify({ title: u.title, summary: u.summary, body: u.body }), "utf8").digest("hex");
}

export const personaName = (id: string | null | undefined): string =>
  (id && personaById(id)?.name) || GOVERNANCE_COPY.someoneElse;

export const nowIso = () => new Date().toISOString();
