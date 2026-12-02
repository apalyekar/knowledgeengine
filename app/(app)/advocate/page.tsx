import type { Metadata } from "next";
import { Suspense } from "react";
import { AdvocateWorkspace } from "@/components/answer/AdvocateWorkspace";
import { PageHeader } from "@/components/shell/PageHeader";
import { PanelSkeleton } from "@/components/studio/Panel";
import { requirePageAccess } from "@/lib/auth/page";
import { can } from "@/lib/auth/permissions";
import { ADVOCATE_COPY } from "@/lib/copy/channels";
import { advocateExampleGroups } from "@/lib/answer/examples";
import { currentResponseSeconds } from "@/lib/obs/responseTime";
import { getCurrentWorkspace } from "@/lib/workspace/current";
import { NAV } from "@/lib/copy/shell";

export const metadata: Metadata = { title: ADVOCATE_COPY.title };

async function Workspace() {
  const session = await requirePageAccess(["askAdvocate"]);
  // The Admin opens the full trace; the Advocate opens the trace summary (spec 7.12).
  const traceBase = can(session.role, "viewPlatform") ? "/platform/traces" : "/advocate/why";
  const { wsId } = await getCurrentWorkspace();
  const [exampleGroups, responseSeconds] = await Promise.all([advocateExampleGroups(wsId), currentResponseSeconds(wsId)]);
  return (
    <>
      {responseSeconds !== null ? (
        <p data-testid="response-time" className="-mt-2 mb-4 text-dense text-ink-secondary">
          {ADVOCATE_COPY.responseTime(responseSeconds)}
        </p>
      ) : null}
      <AdvocateWorkspace traceBase={traceBase} exampleGroups={exampleGroups} />
    </>
  );
}

/** Spec 7.12 and 8.7 advocate workspace. */
export default function AdvocatePage() {
  return (
    <>
      <PageHeader
        title={ADVOCATE_COPY.title}
        description={ADVOCATE_COPY.description}
        breadcrumb={[{ label: NAV.groups.channels }, { label: NAV.items.advocate }]}
      />
      <Suspense fallback={<PanelSkeleton rows={1} />}>
        <Workspace />
      </Suspense>
    </>
  );
}
