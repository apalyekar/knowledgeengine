import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { TraceTimeline } from "@/components/answer/TraceTimeline";
import { PageHeader } from "@/components/shell/PageHeader";
import { PanelSkeleton } from "@/components/studio/Panel";
import { buttonVariants } from "@/components/ui/button";
import { requirePageAccess } from "@/lib/auth/page";
import { can } from "@/lib/auth/permissions";
import { TRACE_VIEW } from "@/lib/copy/channels";
import { NAV } from "@/lib/copy/shell";
import { getAnswerTrace } from "@/lib/obs/traceRead";
import { getCurrentWorkspace } from "@/lib/workspace/current";

export const metadata: Metadata = { title: TRACE_VIEW.title };

const crumbs = [{ label: NAV.groups.channels }, { label: NAV.items.advocate, href: "/advocate" }];

async function Summary({ params }: { params: Promise<{ id: string }> }) {
  const session = await requirePageAccess(["askAdvocate"]);
  const { id } = await params;
  const { wsId } = await getCurrentWorkspace();
  const admin = can(session.role, "viewPlatform");
  const trace = await getAnswerTrace(wsId, id);
  // Advocates see summaries of advocate answers only; member chat traces stay with the Admin.
  if (!trace || (!admin && trace.channel !== "advocate")) {
    return <PageHeader title={TRACE_VIEW.title} description={TRACE_VIEW.notFound} breadcrumb={[...crumbs, { label: TRACE_VIEW.title }]} />;
  }
  return (
    <>
      <PageHeader
        title={TRACE_VIEW.title}
        description={TRACE_VIEW.summaryDescription}
        breadcrumb={[...crumbs, { label: TRACE_VIEW.title }]}
        action={
          admin ? (
            <Link href={`/platform/traces/${encodeURIComponent(trace.traceId)}`} className={buttonVariants({ variant: "secondary" })}>
              {TRACE_VIEW.openFull}
            </Link>
          ) : (
            <Link href="/advocate" className={buttonVariants({ variant: "secondary" })}>
              {TRACE_VIEW.backToAdvocate}
            </Link>
          )
        }
      />
      <TraceTimeline trace={trace} mode="summary" />
    </>
  );
}

/** Spec 7.12 and 8.9: the trace summary an Advocate opens from Why this answer. */
export default function AdvocateWhyPage({ params }: PageProps<"/advocate/why/[id]">) {
  return (
    <Suspense fallback={<PanelSkeleton rows={2} />}>
      <Summary params={params} />
    </Suspense>
  );
}
