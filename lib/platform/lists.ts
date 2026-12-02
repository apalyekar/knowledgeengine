import "server-only";
import { storePage } from "@/lib/db/pagedList";
import { ws } from "@/lib/db/paths";
import { getStore } from "@/lib/db/store";
import type { AuditEvent, Handoff, Trace } from "@/lib/domain/schemas";
import { PAGE_SIZE, paginate, type Page } from "@/lib/paging";

export { PAGE_SIZE, pageParam, paginate, type Page } from "@/lib/paging";

const newestFirst = (a?: string, b?: string) => (b ?? "").localeCompare(a ?? "");

export type AuditFilters = { action?: string; actor?: string; date?: string };

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Keeps only well formed filter values, so a hand edited address cannot break the screen. */
export function auditFilters(params: Record<string, string | string[] | undefined>): AuditFilters {
  const one = (k: string) => {
    const v = params[k];
    const s = (Array.isArray(v) ? v[0] : v)?.trim();
    return s ? s.slice(0, 80) : undefined;
  };
  const date = one("date");
  return { action: one("action"), actor: one("actor"), date: date && DAY.test(date) ? date : undefined };
}

type AuditKey = Pick<AuditEvent, "action" | "actorId" | "at">;

/** Audit events matching every given filter, newest first. The date is a UTC day. */
export function filterAudit<T extends AuditKey>(events: readonly T[], f: AuditFilters): T[] {
  return events
    .filter((e) => (!f.action || e.action === f.action) && (!f.actor || e.actorId === f.actor) && (!f.date || e.at.slice(0, 10) === f.date))
    .sort((a, b) => newestFirst(a.at, b.at));
}

export type AuditRow = AuditEvent & { id: string };

/** The fields the audit filters and order need; the rest of an event is read only for the rows on the page. */
export const AUDIT_KEY_FIELDS = ["action", "actorId", "at"] as const;

/**
 * One page of the workspace audit log, filtered before paging, and every person in it for the filter. Reads the
 * three filter fields of every event, then the whole event only for the page's rows (their before and after
 * values are shown). No composite index is needed. Read only: nothing here writes.
 */
export async function loadAuditPage(
  wsId: string,
  filters: AuditFilters,
  page: number,
  size: number = PAGE_SIZE,
): Promise<Page<AuditRow> & { actors: string[] }> {
  const store = getStore();
  const p = ws(wsId);
  const keys = await store.list<AuditKey>(p.audit(), [], undefined, undefined, { select: AUDIT_KEY_FIELDS });
  const actors = [...new Set(keys.map((e) => e.actorId))].sort();
  const paged = paginate(filterAudit(keys, filters), page, size);
  const full = await store.getAll<AuditEvent>(paged.items.map((e) => p.auditEvent(e.id)));
  // An event removed between the two reads (a workspace reset) is left out rather than shown half read.
  const items = paged.items.flatMap((e, i) => (full[i] ? [{ ...full[i]!, id: e.id }] : []));
  return { ...paged, items, actors };
}

/** What the trace list shows: the table's columns and the link to the full trace. */
export type TraceRow = Pick<Trace, "traceId" | "channel" | "question" | "decision" | "createdAt" | "totalMs" | "risk" | "sample">;
export const TRACE_ROW_FIELDS = ["traceId", "channel", "question", "decision", "createdAt", "totalMs", "risk", "sample"] as const;

/** One page of the workspace's answer traces, newest first, reading only the listed fields of that page. */
export function loadTracePage(wsId: string, page: number, size: number = PAGE_SIZE): Promise<Page<TraceRow & { id: string }>> {
  return storePage<TraceRow>(getStore(), ws(wsId).traces(), { orderBy: ["createdAt", "desc"], select: TRACE_ROW_FIELDS, page, size });
}

export type HandoffRow = Handoff & { id: string };
export const HANDOFF_ROW_FIELDS = ["traceId", "channel", "tier", "category", "routeTo", "expedited", "createdAt"] as const;

/** One page of the workspace's handoff records, newest first. They hold no question text. */
export function loadHandoffPage(wsId: string, page: number, size: number = PAGE_SIZE): Promise<Page<HandoffRow>> {
  return storePage<Handoff>(getStore(), ws(wsId).handoffs(), { orderBy: ["createdAt", "desc"], select: HANDOFF_ROW_FIELDS, page, size });
}
