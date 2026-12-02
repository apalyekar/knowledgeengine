import { AsyncLocalStorage } from "node:async_hooks";

/**
 * An overall time budget for one unit of work (one answer), shared by every upstream call made inside it,
 * including calls that run side by side. Upstream calls shorten their own timeout to what is left and skip
 * retries that would not fit, so retries can never stack past the budget.
 */
const store = new AsyncLocalStorage<{ endsAt: number }>();

/** Runs `fn` with a deadline `ms` from now. A deadline already in force is kept if it ends sooner. */
export function withDeadline<T>(ms: number, fn: () => Promise<T>): Promise<T> {
  const endsAt = Date.now() + ms;
  const current = store.getStore();
  return store.run({ endsAt: current ? Math.min(current.endsAt, endsAt) : endsAt }, fn);
}

/** Milliseconds left in the current deadline, or Infinity outside one. Never negative. */
export function remainingMs(): number {
  const d = store.getStore();
  return d ? Math.max(0, d.endsAt - Date.now()) : Number.POSITIVE_INFINITY;
}
