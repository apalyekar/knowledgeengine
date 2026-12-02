import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { PageHeader } from "@/components/shell/PageHeader";
import { Pagination } from "@/components/shell/Pagination";
import { StatusPill } from "@/components/status/StatusPill";
import { LocalTime } from "@/components/studio/LocalTime";
import { EmptyState, PanelSkeleton } from "@/components/studio/Panel";
import { DataTable, Td, Th, cellLinkClass, rowClass } from "@/components/studio/table";
import { requirePageAccess } from "@/lib/auth/page";
import { can } from "@/lib/auth/permissions";
import { PLATFORM_COPY } from "@/lib/copy/platform";
import { RISK_CATEGORY_LABELS } from "@/lib/copy/risk";
import { NAV } from "@/lib/copy/shell";
import { channelLabel } from "@/lib/platform/labels";
import { listPageSize } from "@/lib/pageSize";
import { pageHref, pageParam } from "@/lib/paging";
import { loadHandoffPage } from "@/lib/platform/lists";
import { getCurrentWorkspace } from "@/lib/workspace/current";

const C = PLATFORM_COPY.handoffs;

export const metadata: Metadata = { title: C.title };

async function HandoffsScreen({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // Spec 6.1: the handoff log is for Legal, Clinical and the Admin. The proxy also sends other roles home.
  const session = await requirePageAccess(["viewHandoffs"]);
  const { wsId } = await getCurrentWorkspace();
  const params = await searchParams;
  const result = await loadHandoffPage(wsId, pageParam(params.page), await listPageSize());
  // Only the Admin may open a full trace (spec 6.1); the others see the record without the link.
  const traces = can(session.role, "viewPlatform");

  if (result.total === 0) {
    return (
      <div className="rounded-lg border border-line bg-surface p-4">
        <EmptyState text={C.empty} />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <DataTable label={C.tableLabel}>
        <thead>
          <tr>
            <Th>{C.columns.time}</Th>
            <Th>{C.columns.category}</Th>
            <Th>{C.columns.routeTo}</Th>
            <Th>{C.columns.channel}</Th>
            <Th>{C.columns.expedited}</Th>
            {traces ? <Th>{C.columns.trace}</Th> : null}
          </tr>
        </thead>
        <tbody>
          {result.items.map((h) => (
            <tr key={h.id} className={rowClass} data-testid="handoff-row">
              <Td className="whitespace-nowrap text-ink-secondary">
                <LocalTime iso={h.createdAt} />
              </Td>
              <Td>
                <span className="font-semibold">{RISK_CATEGORY_LABELS[h.category] ?? h.category}</span>
                <span className="text-ink-secondary">, {h.tier}</span>
              </Td>
              <Td>{h.routeTo}</Td>
              <Td className="whitespace-nowrap">{channelLabel(h.channel)}</Td>
              <Td>{h.expedited ? <StatusPill tone="warning" label={C.yes} /> : <span className="text-ink-secondary">{C.no}</span>}</Td>
              {traces ? (
                <Td>
                  <Link href={`/platform/traces/${encodeURIComponent(h.traceId)}`} className={cellLinkClass}>
                    {C.openTrace}
                  </Link>
                </Td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </DataTable>
      <Pagination paging={result} label={C.title} hrefFor={(p) => pageHref("/platform/handoffs", params, p)} />
    </div>
  );
}

/** Spec 7.17a: the handoff log. Category, route, channel and expedited flag only; no question text. */
export default function HandoffsPage({ searchParams }: PageProps<"/platform/handoffs">) {
  return (
    <>
      <PageHeader title={C.title} description={C.description} breadcrumb={[{ label: NAV.groups.platform }, { label: NAV.items.handoffs }]} />
      <Suspense fallback={<PanelSkeleton rows={1} />}>
        <HandoffsScreen searchParams={searchParams} />
      </Suspense>
    </>
  );
}
