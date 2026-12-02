import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { PageHeader } from "@/components/shell/PageHeader";
import { LocalTime } from "@/components/studio/LocalTime";
import { Notice } from "@/components/studio/Notice";
import { Panel, PanelSkeleton } from "@/components/studio/Panel";
import { ServingBadge } from "@/components/studio/UnitBadge";
import { UnitContentView } from "@/components/studio/UnitContentView";
import { buttonVariants } from "@/components/ui/button";
import { requirePageAccess } from "@/lib/auth/page";
import { NAV } from "@/lib/copy/shell";
import { LIBRARY_SCREEN, REVIEW_SCREEN, SIDE_PANEL, STUDIO_COMMON } from "@/lib/copy/studio";
import { ws } from "@/lib/db/paths";
import { getStore } from "@/lib/db/store";
import type { Source } from "@/lib/domain/schemas";
import { getUnitDetail, listUnits } from "@/lib/studio/data";
import { loadReviewContext, stoppedByReview, unitReviewView } from "@/lib/studio/reviewView";
import { ReviewPill } from "@/components/studio/UnitBadge";
import { unitMeta } from "@/lib/studio/format";
import { canOpenEditor } from "@/lib/studio/access";
import { servedToConsumers } from "@/lib/studio/library";
import { OfflineControl } from "@/components/studio/OfflineControl";
import { getActivePolicy } from "@/lib/risk/policy";
import { offlineControlProps } from "@/lib/studio/offlineView";
import { getCurrentWorkspace } from "@/lib/workspace/current";
import { unitPageTitle } from "@/lib/studio/pageTitles";

export async function generateMetadata({ params }: PageProps<"/studio/library/[id]">): Promise<Metadata> {
  const { id } = await params;
  return { title: await unitPageTitle(id, LIBRARY_SCREEN.title, "published") };
}

const crumbs = [{ label: NAV.groups.studio }, { label: NAV.items.library, href: "/studio/library" }];

async function LibraryUnit({ params }: { params: Promise<{ id: string }> }) {
  const session = await requirePageAccess(["viewLibrary"]);
  const { id } = await params;
  const { wsId, showcase } = await getCurrentWorkspace();
  const detail = await getUnitDetail(wsId, id);
  const consumer = session.role === "advocate";
  const review = detail ? unitReviewView(detail.unit, await loadReviewContext(wsId, await listUnits(wsId))) : null;
  // Consumers see served knowledge only: published, not retired, not offline, and not stopped by the review rules.
  if (!detail || (consumer && !servedToConsumers(detail.unit, stoppedByReview(review!)))) {
    return <PageHeader title={STUDIO_COMMON.notFoundTitle} description={STUDIO_COMMON.notFound} breadcrumb={crumbs} />;
  }
  const { unit } = detail;
  const shown = unit.published ?? unit;
  const offlineProps = offlineControlProps(session.role, unit, detail.variants, showcase, (await getActivePolicy(wsId)).categoryMap.safety?.scriptUnitId);
  const store = getStore();
  const sourceIds = [...new Set(unit.sourceRefs.map((r) => r.sourceId))];
  const sources = (await Promise.all(sourceIds.map(async (sid) => ({ id: sid, doc: await store.get<Source>(ws(wsId).source(sid)) })))).filter(
    (s): s is { id: string; doc: Source } => s.doc !== null,
  );

  return (
    <>
      <PageHeader
        title={shown.title}
        description={unitMeta({ ...unit, version: unit.published?.version ?? unit.version })}
        breadcrumb={[...crumbs, { label: shown.title }]}
        action={
          canOpenEditor(session.role) ? (
            <Link href={`/studio/units/${encodeURIComponent(unit.id)}`} className={buttonVariants({ variant: "secondary" })}>
              {REVIEW_SCREEN.openEditor}
            </Link>
          ) : null
        }
      />
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(280px,360px)]">
        <Panel
          title={LIBRARY_SCREEN.columns.title}
          aside={
            <span className="inline-flex flex-wrap gap-1">
              <ServingBadge unit={unit} merged={detail.edges.some((e) => e.type === "duplicate_of" && e.direction === "out")} />
              <ReviewPill status={review?.status ?? null} />
            </span>
          }
        >
          <div className="flex flex-col gap-4">
            {unit.published ? (
              <p className="text-dense text-ink-secondary">
                {LIBRARY_SCREEN.publishedVersion(unit.published.version)} <LocalTime iso={unit.published.publishedAt} dateOnly />
              </p>
            ) : (
              <Notice>{LIBRARY_SCREEN.notPublished}</Notice>
            )}
            <UnitContentView summary={shown.summary} body={shown.body} />
          </div>
        </Panel>
        <div className="flex flex-col gap-4">
          {offlineProps ? <OfflineControl key={offlineProps.offline ? "offline" : "online"} {...offlineProps} /> : null}
          <Panel title={LIBRARY_SCREEN.sourceOfRecord}>
            {sources.length === 0 ? (
              <p className="text-body text-ink-secondary">{SIDE_PANEL.sourcesEmpty}</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {sources.map((s) => (
                  <li key={s.id} className="flex flex-col">
                    <span className="text-body text-ink">{s.doc.title}</span>
                    {s.doc.sourceOfRecord.reference ? (
                      <span className="text-dense text-ink-secondary">{s.doc.sourceOfRecord.reference}</span>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          <Panel title={SIDE_PANEL.intentsTitle}>
            {detail.intents.length ? (
              <ul className="flex flex-wrap gap-2">
                {detail.intents.map((i) => (
                  <li key={i.id} className="inline-flex h-6 items-center rounded-md border border-line bg-canvas px-2 text-caption font-semibold text-ink-secondary">
                    {i.label}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-body text-ink-secondary">{SIDE_PANEL.intentsEmpty}</p>
            )}
          </Panel>
        </div>
      </div>
    </>
  );
}

/** A published unit as channels serve it, with its source of record. */
export default function LibraryUnitPage({ params }: PageProps<"/studio/library/[id]">) {
  return (
    <Suspense fallback={<PanelSkeleton rows={2} />}>
      <LibraryUnit params={params} />
    </Suspense>
  );
}
