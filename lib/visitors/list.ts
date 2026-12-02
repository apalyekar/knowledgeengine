import "server-only";
import { VISITOR_SESSIONS, visitorSessionPath } from "@/lib/db/paths";
import { getStore, type Store } from "@/lib/db/store";
import { PAGE_SIZE, paginate, type Page } from "@/lib/paging";
import { VISITOR_RETENTION_MS, type VisitorSession } from "./record";

/**
 * The Visitors screen's reads (owner only). The filters (time range, hide my own sessions) and the summary need
 * the records in the retention window, so this reads a few fields of the newest MAX_VISITOR_READ records (ordered
 * by `startedAt`, served by the automatic single field index), filters and pages in memory, then reads whole
 * records only for the page's rows: the same pattern as the audit log (loadAuditPage). Firestore deletes records
 * 30 days after sign in; records past `expireAt` that the TTL policy has not removed yet are skipped here.
 */

/** The most records one visit reads; older ones in the window are left out of the list and the summary. */
export const MAX_VISITOR_READ = 2000;

export const RANGES = { "24h": 24 * 60 * 60 * 1000, "7d": 7 * 24 * 60 * 60 * 1000, "30d": VISITOR_RETENTION_MS } as const;
export type Range = keyof typeof RANGES;
export const DEFAULT_RANGE: Range = "30d";

export type VisitorFilters = { range: Range; hideOwn: boolean };

/** Keeps only known filter values, so a hand edited address cannot break the screen. */
export function visitorFilters(params: Record<string, string | string[] | undefined>): VisitorFilters {
  const one = (k: string) => {
    const v = params[k];
    return (Array.isArray(v) ? v[0] : v)?.trim() ?? "";
  };
  const range = one("range");
  return { range: Object.hasOwn(RANGES, range) ? (range as Range) : DEFAULT_RANGE, hideOwn: one("own") === "hide" };
}

type KeyFields = Pick<VisitorSession, "signInName" | "owner" | "startedAt" | "city" | "region" | "country"> & {
  expireAt?: unknown;
};
export const VISITOR_KEY_FIELDS = ["signInName", "owner", "startedAt", "city", "region", "country", "expireAt"] as const;

export type VisitorRow = Omit<VisitorSession, "expireAt"> & { id: string };

export type VisitorSummary = {
  /** Sign ins in the last 7 days, whatever the filters. */
  sessions: number;
  /** Distinct sign in names in the last 7 days. */
  names: number;
  /** The most common places in the last 7 days, most first, at most five. */
  topLocations: { place: string; count: number }[];
};

/** Milliseconds of a stored time: a Firestore Timestamp, a Date, an ISO string or a number. NaN when unknown. */
export function toMillis(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "string") return Date.parse(value);
  if (typeof value === "number") return value;
  if (value && typeof value === "object" && typeof (value as { toMillis?: unknown }).toMillis === "function") {
    return (value as { toMillis: () => number }).toMillis();
  }
  return Number.NaN;
}

/**
 * Whether a record is still within retention: before its `expireAt`, or, without a readable one, within 30 days
 * of sign in. Records the TTL policy has not deleted yet are left out this way.
 */
export function isRetained(record: { startedAt?: string; expireAt?: unknown }, now: number): boolean {
  const expire = toMillis(record.expireAt);
  if (Number.isFinite(expire)) return now < expire;
  const started = toMillis(record.startedAt);
  return Number.isFinite(started) && now < started + VISITOR_RETENTION_MS;
}

/** "City, Region, Country" with the known parts, or an empty string. */
export function placeOf(record: Pick<VisitorSession, "city" | "region" | "country">): string {
  return [record.city, record.region, record.country].filter((p): p is string => Boolean(p)).join(", ");
}

export function summarize(records: readonly KeyFields[], now: number): VisitorSummary {
  const recent = records.filter((r) => toMillis(r.startedAt) >= now - RANGES["7d"]);
  const places = new Map<string, number>();
  for (const r of recent) {
    const place = placeOf(r);
    if (place) places.set(place, (places.get(place) ?? 0) + 1);
  }
  const topLocations = [...places.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 5)
    .map(([place, count]) => ({ place, count }));
  return { sessions: recent.length, names: new Set(recent.map((r) => r.signInName)).size, topLocations };
}

/** One page of visitor sessions, newest first, with the summary and the time it was read at. Read only. */
export async function loadVisitorPage(
  filters: VisitorFilters,
  page: number,
  size: number = PAGE_SIZE,
  now: number = Date.now(),
  store: Store = getStore(),
  max: number = MAX_VISITOR_READ,
): Promise<Page<VisitorRow> & { summary: VisitorSummary; now: number; capped: boolean }> {
  const read = await store.list<KeyFields>(VISITOR_SESSIONS, [], ["startedAt", "desc"], max, { select: VISITOR_KEY_FIELDS });
  const keys = read.filter((r) => isRetained(r, now));
  const summary = summarize(keys, now);
  const since = now - RANGES[filters.range];
  const matching = keys
    .filter((r) => toMillis(r.startedAt) >= since && !(filters.hideOwn && r.owner === true))
    .sort((a, b) => (b.startedAt ?? "").localeCompare(a.startedAt ?? "") || b.id.localeCompare(a.id));
  const paged = paginate(matching, page, size);
  const full = await store.getAll<VisitorSession>(paged.items.map((r) => visitorSessionPath(r.id)));
  // A record removed between the two reads (TTL) is left out rather than shown half read.
  const items = paged.items.flatMap((r, i) => {
    const doc = full[i];
    if (!doc) return [];
    const { expireAt: _expire, ...rest } = doc;
    void _expire;
    return [{ ...rest, id: r.id }];
  });
  return { ...paged, items, summary, now, capped: read.length >= max };
}
