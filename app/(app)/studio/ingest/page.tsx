import type { Metadata } from "next";
import { Suspense } from "react";
import { PageHeader } from "@/components/shell/PageHeader";
import { PanelSkeleton } from "@/components/studio/Panel";
import { IngestScreen } from "@/components/studio/IngestScreen";
import { requirePageAccess } from "@/lib/auth/page";
import { can } from "@/lib/auth/permissions";
import { NAV } from "@/lib/copy/shell";
import { INGEST_SCREEN } from "@/lib/copy/studio";
import { recentJobs } from "@/lib/studio/data";
import { getCurrentWorkspace } from "@/lib/workspace/current";

export const metadata: Metadata = { title: INGEST_SCREEN.title };

async function IngestContent() {
  const session = await requirePageAccess(["ingest"]);
  const { wsId, showcase } = await getCurrentWorkspace();
  const jobs = await recentJobs(wsId);
  return (
    <IngestScreen
      initialJobs={jobs.map((j) => ({ ...j, key: j.id }))}
      readOnly={showcase}
      canOverride={can(session.role, "resetWorkspace")}
    />
  );
}

/** Spec 7.4a and 8.1a: choose a knowledge base, add files or a sample, and follow each file's steps. */
export default function IngestPage() {
  return (
    <>
      <PageHeader
        title={INGEST_SCREEN.title}
        description={INGEST_SCREEN.description}
        breadcrumb={[{ label: NAV.groups.studio }, { label: NAV.items.ingest }]}
      />
      <Suspense fallback={<PanelSkeleton rows={2} />}>
        <IngestContent />
      </Suspense>
    </>
  );
}
