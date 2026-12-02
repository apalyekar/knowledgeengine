import type { Metadata } from "next";
import { Suspense } from "react";
import { PageHeader } from "@/components/shell/PageHeader";
import { PanelSkeleton } from "@/components/studio/Panel";
import { KnowledgeGraph } from "@/components/studio/graph/KnowledgeGraph";
import { requirePageAccess } from "@/lib/auth/page";
import { GRAPH_SCREEN } from "@/lib/copy/graph";
import { NAV } from "@/lib/copy/shell";
import { canOpenPath } from "@/lib/nav";
import { canOpenEditor } from "@/lib/studio/access";
import { loadGraphData } from "@/lib/studio/graphData";
import { getCurrentWorkspace } from "@/lib/workspace/current";

export const metadata: Metadata = { title: GRAPH_SCREEN.title };

async function Graph() {
  // Same access as the Knowledge library, and the same rules for what each role sees.
  const session = await requirePageAccess(["viewLibrary"]);
  const consumer = session.role === "advocate";
  const { wsId } = await getCurrentWorkspace();
  const data = await loadGraphData(wsId, consumer);
  return (
    <KnowledgeGraph
      data={data}
      consumer={consumer}
      canEdit={canOpenEditor(session.role)}
      canOpenDocuments={canOpenPath(session.role, "/studio/sources/x")}
    />
  );
}

/** The Knowledge Graph (decision log 2026-12-01): a read only map of pieces, their links and their documents. */
export default function GraphPage() {
  return (
    <>
      <PageHeader title={GRAPH_SCREEN.title} description={GRAPH_SCREEN.description} breadcrumb={[{ label: NAV.groups.studio }, { label: NAV.items.graph }]} />
      <Suspense fallback={<PanelSkeleton rows={2} />}>
        <Graph />
      </Suspense>
    </>
  );
}
