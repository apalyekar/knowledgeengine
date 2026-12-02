import "server-only";
import { visitorSessionPath } from "@/lib/db/paths";
import { getStore, type Store } from "@/lib/db/store";
import { endedLocally, endedState, markEnded, markOpen } from "./endedState";

export { markEnded, resetEnded } from "./endedState";

/**
 * Sign out ends an owner session on the server, not only in the browser: owner sessions are checked against the
 * visitor record's `endedAt` for the session's record id. Cheap: a record seen ended is remembered for good, a sign
 * out on this instance is remembered at once (endedState), and a record seen open is not read again for
 * ENDED_CACHE_MS (so a sign out on another instance takes effect there within that time). Only owner sessions are
 * checked.
 */

export const ENDED_CACHE_MS = 30_000;

/**
 * Whether the session with this record id was signed out. A record not written yet (the sign in writes it just
 * after its response) counts as open. A failed read counts as ended, so owner access fails closed.
 */
export async function sessionEnded(vid: string, now: number = Date.now(), store: Store = getStore()): Promise<boolean> {
  if (endedLocally(vid)) return true;
  const seen = endedState.openSeenAt.get(vid);
  if (seen !== undefined && now - seen < ENDED_CACHE_MS) return false;
  try {
    const record = await store.get<{ endedAt?: string }>(visitorSessionPath(vid));
    if (record?.endedAt) {
      markEnded(vid);
      return true;
    }
  } catch {
    return true;
  }
  markOpen(vid, now);
  return false;
}
