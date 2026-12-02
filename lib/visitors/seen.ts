import { after } from "next/server";

/**
 * Last seen throttling for the visitor log. An authenticated request updates its record at most once every
 * SEEN_INTERVAL_MS per server instance: the check is a map lookup, and the write runs after the response with
 * errors swallowed, so pages never wait for it. No store import here, so the session readers stay light; the
 * writer is loaded only when a write is due.
 */

export const SEEN_INTERVAL_MS = 5 * 60 * 1000;

/** Bounded, so a long running instance never grows without limit. Clearing it only allows one early write per record. */
const MAX_TRACKED = 5000;
/** On globalThis, so the sign in route and the pages of one process share it (Next can load a module per bundle). */
const lastWrite = ((globalThis as unknown as Record<string, unknown>)["__ke_visitor_seen"] ??= new Map<string, number>()) as Map<string, number>;

/** Notes a write that just happened (sign in, switch), so the next one waits a full interval. */
export function markSeen(vid: string, now: number = Date.now()): void {
  if (lastWrite.size >= MAX_TRACKED) lastWrite.clear();
  lastWrite.set(vid, now);
}

/** Whether a last seen write is due for this record, and if so notes it as done. */
export function seenDue(vid: string, now: number = Date.now()): boolean {
  const last = lastWrite.get(vid);
  if (last !== undefined && now - last < SEEN_INTERVAL_MS) return false;
  markSeen(vid, now);
  return true;
}

/**
 * Runs best effort work after the response. Outside a request (unit tests, scripts) `after` is unavailable, so
 * the work just starts without being awaited. Never throws.
 */
export function afterResponse(work: () => Promise<unknown>): void {
  const run = () => work().catch(() => undefined);
  try {
    after(run);
  } catch {
    void run();
  }
}

/** Records that a signed in visitor was seen, at most once per interval. Cheap, fire and forget, never throws. */
export function noteSeen(vid: string | undefined, now: number = Date.now()): void {
  try {
    if (!vid || !seenDue(vid, now)) return;
    afterResponse(async () => {
      const { recordSeen } = await import("./record");
      await recordSeen(vid, now);
    });
  } catch {
    // Never in the way of a page.
  }
}

/**
 * Owner sessions on API calls: reads whether the session was signed out (cached, lib/visitors/revoked.ts) so the
 * next request sees it. Fire and forget, never throws; the pages await the same check.
 */
export function refreshOwnerEnded(vid: string | undefined): void {
  if (!vid) return;
  void import("./revoked").then((m) => m.sessionEnded(vid)).catch(() => undefined);
}

/** Test helper. */
export function resetSeen(): void {
  lastWrite.clear();
}
