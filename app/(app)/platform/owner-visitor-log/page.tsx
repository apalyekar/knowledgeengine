import type { Metadata } from "next";
import Form from "next/form";
import Link from "next/link";
import { Suspense } from "react";
import { StatTile } from "@/components/platform/StatTile";
import { PageHeader } from "@/components/shell/PageHeader";
import { Pagination } from "@/components/shell/Pagination";
import { LocalTime } from "@/components/studio/LocalTime";
import { EmptyState, PanelSkeleton } from "@/components/studio/Panel";
import { DataTable, Td, Th, rowClass } from "@/components/studio/table";
import { Button, buttonVariants } from "@/components/ui/button";
import { getPageSession, isOwnerSessionLive, requireOwnerPage } from "@/lib/auth/page";
import { NAV, ROLE_LABELS } from "@/lib/copy/shell";
import { VISITORS_COPY as C } from "@/lib/copy/visitors";
import { listPageSize } from "@/lib/pageSize";
import { pageParam } from "@/lib/paging";
import { shortWorkspace, timeInZone, visitorStatus } from "@/lib/visitors/format";
import { DEFAULT_RANGE, MAX_VISITOR_READ, RANGES, loadVisitorPage, placeOf, visitorFilters, type Range, type VisitorFilters } from "@/lib/visitors/list";

/** The title is given only to the owner, so the tab of anyone else shows nothing about this page. */
export async function generateMetadata(): Promise<Metadata> {
  const session = await getPageSession();
  return (await isOwnerSessionLive(session)) ? { title: C.title, robots: { index: false } } : { robots: { index: false } };
}

type Params = Record<string, string | string[] | undefined>;

function hrefFor(filters: VisitorFilters, page: number): string {
  const q = new URLSearchParams();
  if (filters.range !== DEFAULT_RANGE) q.set("range", filters.range);
  if (filters.hideOwn) q.set("own", "hide");
  if (page > 1) q.set("page", String(page));
  const s = q.toString();
  return s ? `/platform/visitors?${s}` : "/platform/visitors";
}

const fieldClass =
  "h-9 rounded-md border border-line-strong bg-surface px-3 text-body text-ink hover:border-ink-muted focus-visible:border-brand-700 focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-brand-700";

async function VisitorsScreen({ searchParams }: { searchParams: Promise<Params> }) {
  // Owner only: everyone else, the platform admin persona included, gets the ordinary not found page.
  await requireOwnerPage();
  const params = await searchParams;
  const filters = visitorFilters(params);
  const result = await loadVisitorPage(filters, pageParam(params.page), await listPageSize());
  const { now } = result;
  const filtered = filters.range !== DEFAULT_RANGE || filters.hideOwn;
  const { summary } = result;

  return (
    <div className="flex flex-col gap-4">
      <section aria-label={C.summaryLabel}>
        <dl className="grid gap-3 md:grid-cols-3">
          <StatTile label={C.sessions} value={String(summary.sessions)} help={C.sessionsHelp} />
          <StatTile label={C.names} value={String(summary.names)} help={C.namesHelp} />
          <div className="flex flex-col gap-1 rounded-lg border border-line bg-surface p-4">
            <dt className="text-dense font-semibold text-ink-secondary">{C.topLocations}</dt>
            {summary.topLocations.length === 0 ? (
              <dd className="text-body text-ink-secondary">{C.noLocations}</dd>
            ) : (
              <dd>
                <ol className="flex flex-col gap-0.5 text-body text-ink" data-testid="top-locations">
                  {summary.topLocations.map((l) => (
                    <li key={l.place} className="flex justify-between gap-3">
                      <span className="[overflow-wrap:anywhere]">{l.place}</span>
                      <span className="tabular-nums text-ink-secondary">{l.count}</span>
                    </li>
                  ))}
                </ol>
              </dd>
            )}
          </div>
        </dl>
      </section>

      <Form action="/platform/visitors" aria-label={C.filtersLabel} className="flex flex-wrap items-end gap-3 rounded-lg border border-line bg-surface p-4">
        <div className="flex flex-col gap-1">
          <label htmlFor="visitors-range" className="text-dense font-semibold text-ink">
            {C.range}
          </label>
          <select id="visitors-range" name="range" defaultValue={filters.range} className={fieldClass}>
            {(Object.keys(RANGES) as Range[]).map((r) => (
              <option key={r} value={r}>
                {C.ranges[r]}
              </option>
            ))}
          </select>
        </div>
        <label className="flex h-9 items-center gap-2 text-body text-ink">
          <input type="checkbox" name="own" value="hide" defaultChecked={filters.hideOwn} className="size-4 accent-brand-700" />
          {C.hideOwn}
        </label>
        <Button type="submit" variant="secondary">
          {C.apply}
        </Button>
        {filtered ? (
          <Link href="/platform/visitors" className={buttonVariants({ variant: "ghost" })}>
            {C.clear}
          </Link>
        ) : null}
      </Form>

      <p className="text-dense text-ink-secondary" aria-live="polite">
        {C.count(result.total)}
        {result.capped ? <span className="block">{C.capped(new Intl.NumberFormat("en-US").format(MAX_VISITOR_READ))}</span> : null}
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
                <Th>{C.columns.name}</Th>
                <Th>{C.columns.role}</Th>
                <Th>{C.columns.workspace}</Th>
                <Th>{C.columns.location}</Th>
                <Th>{C.columns.timeZone}</Th>
                <Th>{C.columns.started}</Th>
                <Th>{C.columns.status}</Th>
                <Th>{C.columns.lastSeen}</Th>
                <Th>{C.columns.browser}</Th>
              </tr>
            </thead>
            <tbody>
              {result.items.map((v) => {
                const status = visitorStatus(v, now);
                const theirs = timeInZone(v.startedAt, v.timeZone);
                const place = placeOf(v);
                return (
                  <tr key={v.id} className={`${rowClass} align-top`} data-testid="visitor-row" data-owner={v.owner ? "true" : "false"} data-status={status}>
                    <Td className="font-semibold [overflow-wrap:anywhere]">
                      {v.signInName}
                      {v.owner ? <span className="ml-2 text-caption font-normal text-ink-secondary">{C.you}</span> : null}
                    </Td>
                    <Td className="whitespace-nowrap">{ROLE_LABELS[v.role] ?? v.role}</Td>
                    <Td className="font-mono text-caption">{shortWorkspace(v.wsId) || C.unknown}</Td>
                    <Td className="min-w-40">{place || <span className="text-ink-secondary">{C.unknown}</span>}</Td>
                    <Td className="whitespace-nowrap">{v.timeZone ?? <span className="text-ink-secondary">{C.unknown}</span>}</Td>
                    <Td className="whitespace-nowrap">
                      <LocalTime iso={v.startedAt} />
                      {theirs ? <span className="block text-caption text-ink-secondary">{C.theirTime(theirs)}</span> : null}
                    </Td>
                    <Td className="whitespace-nowrap">
                      {status === "signedOut" && v.endedAt ? (
                        <>
                          <span className="block">{C.signedOut}</span>
                          <span className="block text-caption text-ink-secondary">
                            <LocalTime iso={v.endedAt} />
                          </span>
                        </>
                      ) : (
                        C[status]
                      )}
                    </Td>
                    <Td className="whitespace-nowrap text-ink-secondary">
                      <LocalTime iso={v.lastSeenAt} />
                    </Td>
                    <Td className="min-w-40">{v.browser}</Td>
                  </tr>
                );
              })}
            </tbody>
          </DataTable>
          <Pagination paging={result} label={C.title} hrefFor={(p) => hrefFor(filters, p)} />
        </>
      )}
    </div>
  );
}

/**
 * The owner only visitor log (owner decision 2026-12-01). Read only and paged. Served at /platform/visitors: the
 * proxy rewrites owner sessions to this internal path, and for everyone else /platform/visitors has no route, so it
 * answers exactly like any unknown address. Opening this internal path directly also gets not found.
 */
export default function VisitorsPage({ searchParams }: PageProps<"/platform/owner-visitor-log">) {
  return (
    <Suspense fallback={<PanelSkeleton rows={1} />}>
      <VisitorsHeaderAndScreen searchParams={searchParams} />
    </Suspense>
  );
}

/** The header renders only after the owner check, so nothing about this page shows to anyone else. */
async function VisitorsHeaderAndScreen({ searchParams }: { searchParams: Promise<Params> }) {
  await requireOwnerPage();
  return (
    <>
      <PageHeader title={C.title} description={C.description} breadcrumb={[{ label: NAV.groups.platform }, { label: NAV.items.visitors }]} />
      <VisitorsScreen searchParams={searchParams} />
    </>
  );
}
