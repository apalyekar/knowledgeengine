import type { Metadata } from "next";
import Form from "next/form";
import Link from "next/link";
import { Suspense } from "react";
import { PageHeader } from "@/components/shell/PageHeader";
import { Pagination } from "@/components/shell/Pagination";
import { LocalTime } from "@/components/studio/LocalTime";
import { EmptyState, PanelSkeleton } from "@/components/studio/Panel";
import { DataTable, Td, Th, rowClass } from "@/components/studio/table";
import { Button, buttonVariants } from "@/components/ui/button";
import { requirePageAccess } from "@/lib/auth/page";
import { personaById } from "@/lib/auth/personas";
import { PLATFORM_COPY } from "@/lib/copy/platform";
import { NAV } from "@/lib/copy/shell";
import { AUDIT_ACTIONS } from "@/lib/governance/audit";
import { listPageSize } from "@/lib/pageSize";
import { pageParam } from "@/lib/paging";
import { auditFilters, loadAuditPage, type AuditFilters } from "@/lib/platform/lists";
import { actionLabel } from "@/lib/platform/labels";
import { getCurrentWorkspace } from "@/lib/workspace/current";

const C = PLATFORM_COPY.audit;

export const metadata: Metadata = { title: C.title };

type Params = Record<string, string | string[] | undefined>;

const actorName = (id: string) => personaById(id)?.name ?? (id === "system" ? C.system : id);

function hrefFor(filters: AuditFilters, page: number): string {
  const q = new URLSearchParams();
  if (filters.action) q.set("action", filters.action);
  if (filters.actor) q.set("actor", filters.actor);
  if (filters.date) q.set("date", filters.date);
  if (page > 1) q.set("page", String(page));
  const s = q.toString();
  return s ? `/platform/audit?${s}` : "/platform/audit";
}

function Json({ label, value }: { label: string; value: unknown }) {
  return (
    <div className="min-w-0">
      <p className="text-caption font-semibold text-ink-secondary">{label}</p>
      <pre className="mt-1 max-h-60 overflow-auto rounded-md bg-canvas p-2 font-mono text-caption whitespace-pre-wrap text-ink [overflow-wrap:anywhere]">
        {value === null || value === undefined ? C.nothing : JSON.stringify(value, null, 2)}
      </pre>
    </div>
  );
}

const fieldClass =
  "h-9 rounded-md border border-line-strong bg-surface px-3 text-body text-ink hover:border-ink-muted focus-visible:border-brand-700 focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-brand-700";

async function AuditScreen({ searchParams }: { searchParams: Promise<Params> }) {
  // Spec 6.1: viewing the audit log is an Admin action. The proxy also sends other roles to their home.
  await requirePageAccess(["viewPlatform"]);
  const params = await searchParams;
  const filters = auditFilters(params);
  const { wsId } = await getCurrentWorkspace();
  const result = await loadAuditPage(wsId, filters, pageParam(params.page), await listPageSize());
  const filtered = Boolean(filters.action || filters.actor || filters.date);
  const actions = [...new Set<string>([...Object.values(AUDIT_ACTIONS), ...(filters.action ? [filters.action] : [])])].sort((a, b) =>
    actionLabel(a).localeCompare(actionLabel(b)),
  );
  const actors = [...new Set([...result.actors, ...(filters.actor ? [filters.actor] : [])])];

  return (
    <div className="flex flex-col gap-4">
      <Form action="/platform/audit" aria-label={C.filtersLabel} className="flex flex-wrap items-end gap-3 rounded-lg border border-line bg-surface p-4">
        <div className="flex flex-col gap-1">
          <label htmlFor="audit-action" className="text-dense font-semibold text-ink">
            {C.action}
          </label>
          <select id="audit-action" name="action" defaultValue={filters.action ?? ""} className={fieldClass}>
            <option value="">{C.all}</option>
            {actions.map((a) => (
              <option key={a} value={a}>
                {actionLabel(a)}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="audit-actor" className="text-dense font-semibold text-ink">
            {C.actor}
          </label>
          <select id="audit-actor" name="actor" defaultValue={filters.actor ?? ""} className={fieldClass}>
            <option value="">{C.all}</option>
            {actors.map((a) => (
              <option key={a} value={a}>
                {actorName(a)}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="audit-date" className="text-dense font-semibold text-ink">
            {C.date}
          </label>
          <input id="audit-date" name="date" type="date" defaultValue={filters.date ?? ""} className={fieldClass} />
        </div>
        <Button type="submit" variant="secondary">
          {C.apply}
        </Button>
        {filtered ? (
          <Link href="/platform/audit" className={buttonVariants({ variant: "ghost" })}>
            {C.clear}
          </Link>
        ) : null}
      </Form>

      <p className="text-dense text-ink-secondary" aria-live="polite">
        {C.count(result.total)}
      </p>

      {result.total === 0 ? (
        <div className="rounded-lg border border-line bg-surface p-4">
          <EmptyState text={filtered ? C.emptyFiltered : C.empty} />
        </div>
      ) : (
        <>
          <DataTable label={C.tableLabel}>
            <thead>
              <tr>
                <Th>{C.columns.time}</Th>
                <Th>{C.columns.action}</Th>
                <Th>{C.columns.actor}</Th>
                <Th>{C.columns.target}</Th>
                <Th>{C.columns.details}</Th>
              </tr>
            </thead>
            <tbody>
              {result.items.map((e) => (
                <tr key={e.id} className={`${rowClass} align-top`} data-testid="audit-row" data-action={e.action}>
                  <Td className="whitespace-nowrap text-ink-secondary">
                    <LocalTime iso={e.at} />
                  </Td>
                  <Td className="whitespace-nowrap font-semibold">{actionLabel(e.action)}</Td>
                  <Td className="whitespace-nowrap">{actorName(e.actorId)}</Td>
                  <Td className="max-w-xs">
                    <span className="text-ink-secondary">{e.targetType} </span>
                    <span className="font-mono text-caption [overflow-wrap:anywhere]">{e.targetId}</span>
                  </Td>
                  <Td className="min-w-64">
                    <details>
                      <summary className="cursor-pointer rounded-sm text-brand-700 hover:text-brand-800">{C.details}</summary>
                      <div className="mt-2 grid gap-2 md:grid-cols-2">
                        <Json label={C.before} value={e.before} />
                        <Json label={C.after} value={e.after} />
                      </div>
                    </details>
                  </Td>
                </tr>
              ))}
            </tbody>
          </DataTable>
          <Pagination paging={result} label={C.title} hrefFor={(p) => hrefFor(filters, p)} />
        </>
      )}
    </div>
  );
}

/** Spec 7.18 and 8.10: the workspace audit log, filtered by action, person and date. Read only and paged. */
export default function AuditPage({ searchParams }: PageProps<"/platform/audit">) {
  return (
    <>
      <PageHeader title={C.title} description={C.description} breadcrumb={[{ label: NAV.groups.platform }, { label: NAV.items.audit }]} />
      <Suspense fallback={<PanelSkeleton rows={1} />}>
        <AuditScreen searchParams={searchParams} />
      </Suspense>
    </>
  );
}
