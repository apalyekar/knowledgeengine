import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { PageHeader } from "@/components/shell/PageHeader";
import { Notice } from "@/components/studio/Notice";
import { PanelSkeleton } from "@/components/studio/Panel";
import { OfflinePill, UnitBadge } from "@/components/studio/UnitBadge";
import { UnitEditor } from "@/components/studio/UnitEditor/UnitEditor";
import { buttonVariants } from "@/components/ui/button";
import { requirePageAccess } from "@/lib/auth/page";
import { can, canAny } from "@/lib/auth/permissions";
import { DRIFT_NOTICE } from "@/lib/copy/drift";
import { NAV } from "@/lib/copy/shell";
import { EDITOR, STUDIO_COMMON, UNITS_SCREEN } from "@/lib/copy/studio";
import { STAGE_ACTION } from "@/lib/governance/reviews";
import { getUnitDetail, listIntents, type UnitRow } from "@/lib/studio/data";
import { sourceChangePending } from "@/lib/drift/serving";
import { driftNoticeFor } from "@/lib/studio/drift";
import { mergeChoice } from "@/lib/studio/merge";
import { unitMeta } from "@/lib/studio/format";
import { UNIT_ACCESS } from "@/lib/studio/access";
import { OfflineControl } from "@/components/studio/OfflineControl";
import { getActivePolicy } from "@/lib/risk/policy";
import { offlineControlProps } from "@/lib/studio/offlineView";
import { getCurrentWorkspace } from "@/lib/workspace/current";
import { unitPageTitle } from "@/lib/studio/pageTitles";
import { listUnits } from "@/lib/studio/data";
import { loadReviewContext, unitReviewView } from "@/lib/studio/reviewView";

export async function generateMetadata({ params }: PageProps<"/studio/units/[id]">): Promise<Metadata> {
  const { id } = await params;
  return { title: await unitPageTitle(id, UNITS_SCREEN.title) };
}

const crumbs = [{ label: NAV.groups.studio }, { label: NAV.items.library, href: "/studio/library" }];

/**
 * Spec 7.13: a stale unit, or a never published unit whose source changed, says so above the editor and links to
 * the document change, where the proposed update or suggestion is shown.
 */
async function DriftNotice({ wsId, unit, canOpenChange }: { wsId: string; unit: UnitRow; canOpenChange: boolean }) {
  if (unit.status === "retired") return null;
  const pending = sourceChangePending(unit);
  // Stale with no pending document change: the review date passed (lazy expiry).
  const expired = unit.published !== null && unit.servingState === "stale" && !pending;
  const changed = !unit.published && unit.sourceChange?.unitVersion === unit.version;
  if (!pending && !expired && !changed) return null;
  if (expired) {
    return (
      <Notice>
        <span data-testid="drift-notice">{DRIFT_NOTICE.expired(unit.published!.version)}</span>
      </Notice>
    );
  }
  const notice = await driftNoticeFor(wsId, unit);
  const text = !pending
    ? DRIFT_NOTICE.sourceChanged
    : notice?.suggestion
      ? DRIFT_NOTICE.suggestion(unit.published!.version)
      : DRIFT_NOTICE.stale(unit.published!.version);
  return (
    <Notice>
      <span data-testid="drift-notice">
        {text}
      </span>
      {notice && canOpenChange ? (
        <>
          {" "}
          <Link
            href={`/studio/drift/${encodeURIComponent(notice.alertId)}`}
            className="rounded-sm font-semibold text-brand-800 underline underline-offset-2 hover:text-brand-700"
          >
            {DRIFT_NOTICE.viewChange}
          </Link>
        </>
      ) : null}
    </Notice>
  );
}

async function UnitContent({ params }: { params: Promise<{ id: string }> }) {
  const session = await requirePageAccess(UNIT_ACCESS);
  const { id } = await params;
  const { wsId, showcase } = await getCurrentWorkspace();
  const detail = await getUnitDetail(wsId, id);
  if (!detail) {
    return <PageHeader title={STUDIO_COMMON.notFoundTitle} description={STUDIO_COMMON.notFound} breadcrumb={crumbs} />;
  }
  const { unit } = detail;
  const [intents, allUnits] = await Promise.all([listIntents(wsId), listUnits(wsId)]);
  const review = unitReviewView(unit, await loadReviewContext(wsId, allUnits));
  const offlineProps = offlineControlProps(session.role, unit, detail.variants, showcase, (await getActivePolicy(wsId)).categoryMap.safety?.scriptUnitId);
  // Authors decide merges where they work (spec 6.1); approvers also see the panel on the review screen.
  const merge = canAny(session.role, ["editDraft", "acceptSuggestion"])
    ? mergeChoice(detail, { personaId: session.personaId, role: session.role })
    : null;
  const approver = canAny(session.role, ["approvePeer", "approveLegal", "approveClinical"]);
  const reviewHref = approver ? `/studio/review/${encodeURIComponent(unit.id)}` : undefined;
  const mayDecide = detail.stage !== null && unit.status === "in_review" && can(session.role, STAGE_ACTION[detail.stage]);
  const mayPublish = unit.status === "approved" && unit.published?.version !== unit.version && approver;
  return (
    <>
      <PageHeader
        title={unit.title}
        description={unitMeta(unit)}
        breadcrumb={[...crumbs, { label: unit.title }]}
        action={
          <div className="flex items-center gap-3">
            <UnitBadge
              unit={unit}
              stage={unit.status === "in_review" ? detail.stage : null}
              merged={detail.edges.some((e) => e.type === "duplicate_of" && e.direction === "out")}
            />
            {unit.status === "approved" && unit.published?.version === unit.version ? null : <OfflinePill unit={unit} />}
            {reviewHref && (mayDecide || mayPublish) ? (
              <Link href={reviewHref} className={buttonVariants({ variant: "primary" })}>
                {EDITOR.openReview}
              </Link>
            ) : null}
          </div>
        }
      />
      <DriftNotice wsId={wsId} unit={unit} canOpenChange={canAny(session.role, ["simulateDrift", "resolveConflict"])} />
      {offlineProps ? <OfflineControl key={offlineProps.offline ? "offline" : "online"} {...offlineProps} /> : null}
      <UnitEditor
        detail={detail}
        canEdit={can(session.role, "editDraft") && !showcase}
        canRunChecks={can(session.role, "ingest")}
        canSubmit={can(session.role, "submit")}
        readOnly={showcase}
        reviewHref={reviewHref}
        intentOptions={intents.map((i) => ({ id: i.id, label: i.label }))}
        merge={merge ? { ...merge, readOnly: showcase } : null}
        review={review}
      />
    </>
  );
}

/** Spec 7.7 and 8.3: the unit editor with its side panel. */
export default function UnitPage({ params }: PageProps<"/studio/units/[id]">) {
  return (
    <Suspense fallback={<PanelSkeleton rows={2} />}>
      <UnitContent params={params} />
    </Suspense>
  );
}
