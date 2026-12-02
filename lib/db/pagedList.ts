import "server-only";
import { PAGE_SIZE, pageWindow, type Page } from "@/lib/paging";
import type { OrderBy, Store } from "./store";

/**
 * One page of a whole collection, read in the store: a count, then only the page's documents in the given order,
 * with only the given fields. For collections that grow without bound and are listed without filters, so the
 * query needs no composite index (orderBy on one field). Documents without the orderBy field are not listed
 * (every writer of the collections paged this way sets it). A page past the end shows the last page.
 *
 * Page 1 counts and reads together. A later page counts first and reads only the clamped window, so a stale or
 * hand edited page number never sends an offset past the end (Firestore bills skipped documents as reads).
 */
export async function storePage<T>(
  store: Store,
  col: string,
  opts: { orderBy: OrderBy; select: readonly string[]; page: number; size?: number },
): Promise<Page<T & { id: string }>> {
  const size = Math.max(1, Math.floor(opts.size ?? PAGE_SIZE));
  const read = (offset: number) => store.list<T>(col, [], opts.orderBy, size, { select: opts.select, ...(offset ? { offset } : {}) });
  if (!(opts.page > 1)) {
    const [total, items] = await Promise.all([store.count(col), read(0)]);
    return { items, page: 1, pages: pageWindow(1, total, size).pages, total, size };
  }
  const total = await store.count(col);
  const w = pageWindow(opts.page, total, size);
  const items = total === 0 ? [] : await read(w.offset);
  return { items, page: w.page, pages: w.pages, total, size };
}
