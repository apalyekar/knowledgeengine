/**
 * List paging shared by every list screen. Pure functions, safe on the server, in tests and in client code.
 * Pages are 1 based and live in the address (`?page=N`), so a link or the back button keeps the place.
 */

/** Rows per page on every list screen. */
export const PAGE_SIZE = 25;

/**
 * Browser tests set this cookie to page short seeded lists without adding rows to the shared seed. Read only on
 * the browser test server (lib/pageSize.ts).
 */
export const TEST_PAGE_SIZE_COOKIE = "ke_test_page_size";

/** The highest page number read from an address. Larger numbers read as this, then clamp to the last page. */
export const MAX_PAGE = 10_000;

export type Page<T> = { items: T[]; page: number; pages: number; total: number; size: number };

type Params = Record<string, string | string[] | undefined>;

/**
 * Reads a 1 based page number from a search parameter: digits only, at most MAX_PAGE. Anything else is page 1.
 */
export function pageParam(value: string | string[] | undefined): number {
  const raw = (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
  if (!/^\d{1,12}$/.test(raw)) return 1;
  const n = Number(raw);
  return n < 1 ? 1 : Math.min(n, MAX_PAGE);
}

/**
 * Where a page starts for a list of `total` items. A page past the end shows the last page, so an old link
 * after rows were removed still shows something.
 */
export function pageWindow(page: number, total: number, size: number = PAGE_SIZE): { page: number; pages: number; offset: number } {
  const per = Math.max(1, Math.floor(size));
  const pages = Math.max(1, Math.ceil(Math.max(0, total) / per));
  const current = Math.min(Math.max(1, Math.floor(Number.isFinite(page) ? Math.min(page, MAX_PAGE) : 1)), pages);
  return { page: current, pages, offset: (current - 1) * per };
}

/** One page of an already filtered and sorted list. */
export function paginate<T>(items: readonly T[], page: number, size: number = PAGE_SIZE): Page<T> {
  const per = Math.max(1, Math.floor(size));
  const w = pageWindow(page, items.length, per);
  return { items: items.slice(w.offset, w.offset + per), page: w.page, pages: w.pages, total: items.length, size: per };
}

/**
 * The address of another page of the same list: every other search parameter (filters, search) is kept, and
 * page 1 drops the page parameter so the plain address stays the canonical first page.
 */
export function pageHref(pathname: string, params: Params, page: number, param: string = "page"): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (k === param || v === undefined) continue;
    for (const one of Array.isArray(v) ? v : [v]) q.append(k, one);
  }
  if (page > 1) q.set(param, String(Math.floor(page)));
  const s = q.toString();
  return s ? `${pathname}?${s}` : pathname;
}

/**
 * The page numbers to show as links: the first and last page, the current page and its neighbours, with
 * "gap" where pages are left out. Short lists show every page.
 */
export function pageNumbers(page: number, pages: number): (number | "gap")[] {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
  const keep = new Set([1, pages, page - 1, page, page + 1].filter((n) => n >= 1 && n <= pages));
  // Near either end, show enough neighbours that the row keeps the same length.
  if (page <= 3) [2, 3, 4].forEach((n) => keep.add(n));
  if (page >= pages - 2) [pages - 3, pages - 2, pages - 1].forEach((n) => keep.add(n));
  const sorted = [...keep].sort((a, b) => a - b);
  const out: (number | "gap")[] = [];
  for (const n of sorted) {
    const prev = out[out.length - 1];
    if (typeof prev === "number" && n - prev === 2) out.push(prev + 1);
    else if (typeof prev === "number" && n - prev > 2) out.push("gap");
    out.push(n);
  }
  return out;
}
