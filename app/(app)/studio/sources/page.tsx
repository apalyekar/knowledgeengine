import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { PageHeader } from "@/components/shell/PageHeader";
import { Pagination } from "@/components/shell/Pagination";
import { LocalTime } from "@/components/studio/LocalTime";
import { EmptyState, PanelSkeleton } from "@/components/studio/Panel";
import { DataTable, Td, Th, cellLinkClass, rowClass } from "@/components/studio/table";
import { StatusPill } from "@/components/status/StatusPill";
import { buttonVariants } from "@/components/ui/button";
import { requirePageAccess } from "@/lib/auth/page";
import { can } from "@/lib/auth/permissions";
import { NAV } from "@/lib/copy/shell";
import { KB_LABELS, SOURCES_SCREEN, STUDIO_COMMON } from "@/lib/copy/studio";
import { listPageSize } from "@/lib/pageSize";
import { pageHref, pageParam, paginate } from "@/lib/paging";
import { listSources } from "@/lib/studio/data";
import { sourceBadge } from "@/lib/studio/status";
import { getCurrentWorkspace } from "@/lib/workspace/current";

export const metadata: Metadata = { title: SOURCES_SCREEN.title };

const ACCESS = ["ingest", "retireSource"] as const;

async function IngestAction() {
  const session = await requirePageAccess(ACCESS);
  if (!can(session.role, "ingest")) return null;
  return (
    <Link href="/studio/ingest" className={buttonVariants({ variant: "primary" })}>
      {SOURCES_SCREEN.ingestAction}
    </Link>
  );
}

async function SourcesTable({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requirePageAccess(ACCESS);
  const { wsId } = await getCurrentWorkspace();
  const params = await searchParams;
  const showRemoved = params.removed === "1";
  const all = await listSources(wsId);
  // Removed documents are hidden unless asked for; their record stays.
  const sources = showRemoved ? all : all.filter((s) => s.status !== "retired");
  const removedCount = all.length - all.filter((s) => s.status !== "retired").length;
  const toggle = removedCount ? (
    <p className="text-dense">
      <Link href={showRemoved ? "/studio/sources" : "/studio/sources?removed=1"} className={cellLinkClass} data-testid="toggle-removed">
        {showRemoved ? SOURCES_SCREEN.hideRemoved : SOURCES_SCREEN.showRemoved}
      </Link>
    </p>
  ) : null;
  const result = paginate(sources, pageParam(params.page), await listPageSize());
  if (sources.length === 0) {
    return (
      <div className="flex flex-col gap-3">
        <section className="rounded-lg border border-line bg-surface p-4">
          <EmptyState text={SOURCES_SCREEN.empty} />
        </section>
        {toggle}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
    <DataTable label={SOURCES_SCREEN.title}>
      <thead>
        <tr>
          <Th>{SOURCES_SCREEN.columns.title}</Th>
          <Th>{SOURCES_SCREEN.columns.kb}</Th>
          <Th align="right">{SOURCES_SCREEN.columns.version}</Th>
          <Th>{SOURCES_SCREEN.columns.status}</Th>
          <Th>{SOURCES_SCREEN.columns.checks}</Th>
          <Th>{SOURCES_SCREEN.columns.updated}</Th>
        </tr>
      </thead>
      <tbody>
        {result.items.map((s) => {
          const badge = sourceBadge(s.status, s);
          return (
            <tr key={s.id} className={rowClass} data-testid="source-row">
              <Td>
                <Link href={`/studio/sources/${encodeURIComponent(s.id)}`} className={cellLinkClass}>
                  {s.title}
                </Link>
              </Td>
              <Td>{KB_LABELS[s.kb]}</Td>
              <Td align="right">{s.currentVersion > 0 ? STUDIO_COMMON.version(s.currentVersion) : STUDIO_COMMON.noDate}</Td>
              <Td>
                <StatusPill tone={badge.tone} label={badge.label} />
              </Td>
              <Td className="text-ink-secondary">
                {s.unitCount === 0 ? SOURCES_SCREEN.noUnitsYet : SOURCES_SCREEN.checkSummary(s.fails, s.warns)}
              </Td>
              <Td className="text-ink-secondary">
                <LocalTime iso={s.updatedAt} />
              </Td>
            </tr>
          );
        })}
      </tbody>
    </DataTable>
    <Pagination paging={result} label={SOURCES_SCREEN.title} hrefFor={(p) => pageHref("/studio/sources", params, p)} />
    {toggle}
    </div>
  );
}

/** Spec 8.2: sources with status, knowledge base, version and check summary. */
export default function SourcesPage({ searchParams }: PageProps<"/studio/sources">) {
  return (
    <>
      <PageHeader
        title={SOURCES_SCREEN.title}
        description={SOURCES_SCREEN.description}
        breadcrumb={[{ label: NAV.groups.studio }, { label: NAV.items.sources }]}
        action={
          <Suspense fallback={null}>
            <IngestAction />
          </Suspense>
        }
      />
      <Suspense fallback={<PanelSkeleton />}>
        <SourcesTable searchParams={searchParams} />
      </Suspense>
    </>
  );
}
