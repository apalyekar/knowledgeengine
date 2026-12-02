import { unitText } from "@/lib/checks/text";
import type { Unit } from "@/lib/domain/schemas";
import type { ReviewStatus } from "@/lib/drift/serving";

export const LIBRARY_STATUSES = ["published", "live", "stale", "draft", "in_review", "changes_requested", "approved", "retired", "all"] as const;
export type LibraryStatus = (typeof LIBRARY_STATUSES)[number];
/** Consumers (advocates) see published knowledge only (spec 7.9: non consumers can see all states). */
export const CONSUMER_STATUSES: readonly LibraryStatus[] = ["published", "live", "stale"];

export type LibraryFilters = {
  q: string;
  kb: string;
  domain: string;
  intent: string;
  type: string;
  status: LibraryStatus;
  /** Review date status: one of REVIEW_FILTERS, or empty for any. */
  review: string;
};

/** Review status filter values. Review overdue includes pieces the safety rule keeps live. */
export const REVIEW_FILTERS = ["due_soon", "overdue", "offline_review", "offline_expired"] as const;
export type ReviewFilter = (typeof REVIEW_FILTERS)[number];

export function matchesReviewFilter(status: ReviewStatus | null, filter: string): boolean {
  if (!filter) return true;
  if (filter === "overdue") return status === "overdue" || status === "urgent";
  return status === filter;
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? (v[0] ?? "") : (v ?? "")).trim().slice(0, 200);

/**
 * The status shown when none is chosen: consumers see published knowledge; everyone else sees every state, since
 * the library is the one place to reach all knowledge (owner decision 2026-11-30).
 */
export const defaultStatus = (consumer: boolean): LibraryStatus => (consumer ? "published" : "all");

/** Reads filters from search params, keeping only known statuses and the ones the viewer may use. */
export function parseFilters(params: Record<string, string | string[] | undefined>, consumer: boolean): LibraryFilters {
  const raw = one(params.status) as LibraryStatus;
  const allowed = consumer ? CONSUMER_STATUSES : LIBRARY_STATUSES;
  return {
    q: one(params.q),
    kb: one(params.kb),
    domain: one(params.domain),
    intent: one(params.intent),
    type: one(params.type),
    status: allowed.includes(raw) ? raw : defaultStatus(consumer),
    review: (REVIEW_FILTERS as readonly string[]).includes(one(params.review)) ? one(params.review) : "",
  };
}

/**
 * The Knowledge library's rule for consumers: published, not retired, not taken offline, and not stopped by the
 * review or expiry rule. Shared by the library and the Knowledge Graph so the two never disagree.
 */
export const servedToConsumers = (u: Pick<Unit, "published" | "status" | "offline">, stoppedByRule: boolean): boolean =>
  Boolean(u.published) && u.status !== "retired" && !u.offline && !stoppedByRule;

type LibraryUnit = Unit & { id: string };

function statusMatches(u: LibraryUnit, status: LibraryStatus): boolean {
  switch (status) {
    case "all":
      return true;
    case "published":
      return u.published !== null && u.status !== "retired";
    case "live":
      return u.published !== null && u.status !== "retired" && u.servingState === "live";
    case "stale":
      return u.published !== null && u.status !== "retired" && u.servingState === "stale";
    default:
      return u.status === status;
  }
}

/** The text a library search matches: the published copy when there is one, else the working copy. */
export function searchableText(u: LibraryUnit): string {
  const shown = u.published ?? u;
  return `${unitText(shown)}\n${u.domain}\n${u.topic}\n${u.subtopic}`.toLowerCase();
}

/** `reviewOf` gives each unit's review status, for the review filter; without it that filter matches nothing. */
export function filterLibrary<U extends LibraryUnit>(units: readonly U[], f: LibraryFilters, reviewOf?: (u: U) => ReviewStatus | null): U[] {
  const terms = f.q.toLowerCase().split(/\s+/).filter(Boolean);
  return units.filter(
    (u) =>
      statusMatches(u, f.status) &&
      (!f.review || matchesReviewFilter(reviewOf ? reviewOf(u) : null, f.review)) &&
      (!f.kb || u.kb === f.kb) &&
      (!f.domain || u.domain === f.domain) &&
      (!f.intent || u.intentIds.includes(f.intent)) &&
      (!f.type || u.type === f.type) &&
      (terms.length === 0 || terms.every((t) => searchableText(u).includes(t))),
  );
}
