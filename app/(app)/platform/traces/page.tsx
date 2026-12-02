import type { Metadata } from "next";
import { Suspense } from "react";
import { TracesTable } from "@/components/platform/TracesTable";
import { PageHeader } from "@/components/shell/PageHeader";
import { Pagination } from "@/components/shell/Pagination";
import { EmptyState, PanelSkeleton } from "@/components/studio/Panel";
import { requirePageAccess } from "@/lib/auth/page";
import { PLATFORM_COPY } from "@/lib/copy/platform";
import { NAV } from "@/lib/copy/shell";
import { listPageSize } from "@/lib/pageSize";
import { pageHref, pageParam } from "@/lib/paging";
import { loadTracePage } from "@/lib/platform/lists";
import { getCurrentWorkspace } from "@/lib/workspace/current";

const C = PLATFORM_COPY.traces;

export const metadata: Metadata = { title: C.title };

async function TracesScreen({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // Spec 6.1: viewing traces is an Admin action. The proxy also sends other roles to their home.
  await requirePageAccess(["viewPlatform"]);
  const { wsId } = await getCurrentWorkspace();
  const params = await searchParams;
  const result = await loadTracePage(wsId, pageParam(params.page), await listPageSize());
  if (result.total === 0) {
    return (
      <div className="rounded-lg border border-line bg-surface p-4">
        <EmptyState text={C.empty} />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <TracesTable traces={result.items} />
      <Pagination paging={result} label={C.title} hrefFor={(p) => pageHref("/platform/traces", params, p)} />
    </div>
  );
}

/** Spec 7.16 and 8.10: every answer trace in the workspace, newest first, for the Admin. */
export default function TracesPage({ searchParams }: PageProps<"/platform/traces">) {
  return (
    <>
      <PageHeader title={C.title} description={C.description} breadcrumb={[{ label: NAV.groups.platform }, { label: NAV.items.traces }]} />
      <Suspense fallback={<PanelSkeleton rows={1} />}>
        <TracesScreen searchParams={searchParams} />
      </Suspense>
    </>
  );
}
