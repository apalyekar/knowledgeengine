import type { Metadata } from "next";
import { Suspense } from "react";
import { TraceTimeline } from "@/components/answer/TraceTimeline";
import { PageHeader } from "@/components/shell/PageHeader";
import { StatusPill } from "@/components/status/StatusPill";
import { PanelSkeleton } from "@/components/studio/Panel";
import { requirePageAccess } from "@/lib/auth/page";
import { TRACE_VIEW } from "@/lib/copy/channels";
import { NAV } from "@/lib/copy/shell";
import { getAnswerTrace } from "@/lib/obs/traceRead";
import { getCurrentWorkspace } from "@/lib/workspace/current";

export const metadata: Metadata = { title: TRACE_VIEW.fullTitle };

const crumbs = [{ label: NAV.groups.platform }, { label: NAV.items.traces }];

async function FullTrace({ params }: { params: Promise<{ id: string }> }) {
  // Spec 6.1: viewing traces is an Admin action. The proxy also sends other roles to their home.
  await requirePageAccess(["viewPlatform"]);
  const { id } = await params;
  const { wsId } = await getCurrentWorkspace();
  const trace = await getAnswerTrace(wsId, id);
  if (!trace) {
    return <PageHeader title={TRACE_VIEW.fullTitle} description={TRACE_VIEW.notFound} breadcrumb={[...crumbs, { label: TRACE_VIEW.fullTitle }]} />;
  }
  return (
    <>
      <PageHeader title={TRACE_VIEW.fullTitle} description={TRACE_VIEW.description} breadcrumb={[...crumbs, { label: trace.traceId }]} />
      {trace.sample ? (
        <p data-testid="trace-sample" className="flex flex-wrap items-center gap-2 text-body text-ink-secondary">
          <StatusPill tone="info" label={TRACE_VIEW.sample} />
          {TRACE_VIEW.sampleNote}
        </p>
      ) : null}
      <TraceTimeline trace={trace} mode="full" />
    </>
  );
}

/** Spec 7.16 and 8.9: the full answer trace for the Admin. */
export default function TracePage({ params }: PageProps<"/platform/traces/[id]">) {
  return (
    <Suspense fallback={<PanelSkeleton rows={3} />}>
      <FullTrace params={params} />
    </Suspense>
  );
}
