/**
 * Sessions known to be signed out, shared by every bundle of one server process (kept on globalThis). No store
 * import, so the session reader can check it synchronously; lib/visitors/revoked.ts fills it from the store.
 */

const MAX_TRACKED = 5000;

type State = { ended: Set<string>; openSeenAt: Map<string, number> };

export const endedState = ((globalThis as unknown as Record<string, unknown>)["__ke_visitor_revoked"] ??= {
  ended: new Set<string>(),
  openSeenAt: new Map<string, number>(),
}) as State;

/** Notes a sign out, before the visitor record is updated. */
export function markEnded(vid: string): void {
  if (endedState.ended.size >= MAX_TRACKED) endedState.ended.clear();
  endedState.ended.add(vid);
  endedState.openSeenAt.delete(vid);
}

/** Whether this process already knows the session was signed out. */
export function endedLocally(vid: string | undefined): boolean {
  return vid !== undefined && endedState.ended.has(vid);
}

/** Notes that the record was read and found open. */
export function markOpen(vid: string, now: number): void {
  if (endedState.openSeenAt.size >= MAX_TRACKED) endedState.openSeenAt.clear();
  endedState.openSeenAt.set(vid, now);
}

/** Test helper. */
export function resetEnded(): void {
  endedState.ended.clear();
  endedState.openSeenAt.clear();
}
