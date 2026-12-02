import "server-only";
import { ws } from "@/lib/db/paths";
import { getStore } from "@/lib/db/store";
import type { Trace } from "@/lib/domain/schemas";

/** How many recent completed answers the figure is taken from, and how few hide it. */
export const RESPONSE_TIME_WINDOW = 20;
export const RESPONSE_TIME_MIN_ANSWERS = 3;
export const RESPONSE_TIME_CACHE_MS = 30_000;
/** Traces read to find the window, allowing for errors among them. */
const READ_LIMIT = 50;

/** Reasons that mean the answer failed rather than completed; they do not count. */
const FAILED_REASONS = new Set(["error", "ai_cap"]);

type TimedTrace = Pick<Trace, "createdAt" | "totalMs" | "reason" | "sample">;

/**
 * The median total answer time of the most recent completed answers, in whole seconds (at least 1), or null when
 * there are fewer than RESPONSE_TIME_MIN_ANSWERS. Answers that failed (an error or the daily cap), traces with
 * no recorded time and the seed's sample traces (not answers given right now) are left out. Traces may come in any order; the newest RESPONSE_TIME_WINDOW are used.
 */
export function medianResponseSeconds(traces: readonly TimedTrace[]): number | null {
  const times = traces
    .filter((t) => !t.sample && typeof t.totalMs === "number" && Number.isFinite(t.totalMs) && t.totalMs >= 0 && !(t.reason && FAILED_REASONS.has(t.reason)))
    .sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""))
    .slice(0, RESPONSE_TIME_WINDOW)
    .map((t) => t.totalMs as number)
    .sort((a, b) => a - b);
  if (times.length < RESPONSE_TIME_MIN_ANSWERS) return null;
  const mid = Math.floor(times.length / 2);
  const median = times.length % 2 ? times[mid] : (times[mid - 1] + times[mid]) / 2;
  return Math.max(1, Math.round(median / 1000));
}

const cache = new Map<string, { at: number; value: Promise<number | null> }>();

/**
 * The workspace's current response time for the top of the advocate view and the member chat. Cached per
 * workspace for 30 seconds on this instance. Best effort: a failed read hides the line.
 */
export function currentResponseSeconds(wsId: string, now: number = Date.now()): Promise<number | null> {
  const hit = cache.get(wsId);
  if (hit && now - hit.at < RESPONSE_TIME_CACHE_MS) return hit.value;
  const value = getStore()
    .list<TimedTrace>(ws(wsId).traces(), [], ["createdAt", "desc"], READ_LIMIT)
    .then(medianResponseSeconds)
    .catch((e: unknown) => {
      console.error("Response time read failed", e instanceof Error ? e.name : "error");
      cache.delete(wsId);
      return null;
    });
  if (cache.size > 500) cache.clear();
  cache.set(wsId, { at: now, value });
  return value;
}

/** For tests. */
export function clearResponseTimeCache(): void {
  cache.clear();
}
