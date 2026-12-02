type Bucket = { tokens: number; at: number };

const buckets = new Map<string, Bucket>();

/**
 * In memory token bucket: `perMinute` tokens refill evenly over a minute and the bucket starts full.
 * Valid for a prototype with at most two instances (spec 11).
 */
export function rateLimit(key: string, perMinute: number, now: number = Date.now()): { ok: boolean; retryAfterSec: number } {
  const ratePerMs = perMinute / 60_000;
  const b = buckets.get(key) ?? { tokens: perMinute, at: now };
  b.tokens = Math.min(perMinute, b.tokens + Math.max(0, now - b.at) * ratePerMs);
  b.at = now;
  if (b.tokens >= 1) {
    b.tokens -= 1;
    buckets.set(key, b);
    return { ok: true, retryAfterSec: 0 };
  }
  buckets.set(key, b);
  return { ok: false, retryAfterSec: Math.max(1, Math.ceil((1 - b.tokens) / ratePerMs / 1000)) };
}

/**
 * Whether `rateLimit(key, perMinute)` would allow a call now, without taking a token. Lets a caller count only
 * some calls (for example failed sign ins) while still refusing early once the bucket is empty.
 */
export function peekRateLimit(key: string, perMinute: number, now: number = Date.now()): { ok: boolean; retryAfterSec: number } {
  const ratePerMs = perMinute / 60_000;
  const b = buckets.get(key);
  if (!b) return { ok: true, retryAfterSec: 0 };
  const tokens = Math.min(perMinute, b.tokens + Math.max(0, now - b.at) * ratePerMs);
  if (tokens >= 1) return { ok: true, retryAfterSec: 0 };
  return { ok: false, retryAfterSec: Math.max(1, Math.ceil((1 - tokens) / ratePerMs / 1000)) };
}

/** Test helper. */
export function resetRateLimits(): void {
  buckets.clear();
}
