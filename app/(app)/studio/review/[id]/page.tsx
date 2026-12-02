import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { PageHeader } from "@/components/shell/PageHeader";
import { ApprovalPath } from "@/components/studio/ApprovalPath";
import { DiffView } from "@/components/studio/DiffView";
import { Notice } from "@/components/studio/Notice";
import { Panel, PanelSkeleton } from "@/components/studio/Panel";
import { ConflictPanel, DecisionPanel, MergePanel, PublishPanel } from "@/components/studio/ReviewActions";
import { UnitBadge } from "@/components/studio/UnitBadge";
import { UnitContentView } from "@/components/studio/UnitContentView";
import { SidePanel } from "@/components/studio/UnitEditor/SidePanel";
import { ShowcaseNote } from "@/components/studio/Notice";
import { requirePageAccess, type PageSession } from "@/lib/auth/page";
import { can, canAny } from "@/lib/auth/permissions";
import { OWNER_PERSONA, PERSONAS } from "@/lib/auth/personas";
import { unitText } from "@/lib/checks/text";
import { DRIFT_REVIEW } from "@/lib/copy/drift";
import { STAGE_LABELS } from "@/lib/copy/governance";
import { NAV, ROLE_LABELS } from "@/lib/copy/shell";
import { REVIEW_SCREEN, STUDIO_COMMON } from "@/lib/copy/studio";
import { STAGE_ACTION } from "@/lib/governance/reviews";
import { getUnitDetail, type UnitDetail } from "@/lib/studio/data";
import { driftReviewInfo, type DriftReviewInfo } from "@/lib/studio/drift";
import { hasChanges, diffText } from "@/lib/studio/diff";
import { unitMeta } from "@/lib/studio/format";
import { decisionBlock } from "@/lib/studio/decisionBlock";
import { mergeChoice } from "@/lib/studio/merge";
import type { Stage } from "@/lib/studio/status";
import { getCurrentWorkspace } from "@/lib/workspace/current";
import { unitPageTitle } from "@/lib/studio/pageTitles";

export async function generateMetadata({ params }: PageProps<"/studio/review/[id]">): Promise<Metadata> {
  const { id } = await params;
  return { title: await unitPageTitle(id, REVIEW_SCREEN.title) };
}

const APPROVALS = ["approvePeer", "approveLegal", "approveClinical"] as const;
const crumbs = [{ label: NAV.groups.studio }, { label: NAV.items.library, href: "/studio/library" }];
const NAMES = Object.fromEntries([...PERSONAS, OWNER_PERSONA].map((p) => [p.id, p.name]));
const STAGE_ROLE = { peer: ROLE_LABELS.reviewer, legal: ROLE_LABELS.legal, clinical: ROLE_LABELS.clinical } as const;
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** Why this viewer can't publish now, or null when they can. */
function publishBlock(detail: UnitDetail, session: PageSession): string | null {
  const { unit, stages } = detail;
  const last: Stage = stages[stages.length - 1];
  if (unit.status !== "approved") {
    const waitingFor = detail.stage ?? stages[0];
    return REVIEW_SCREEN.publishWaiting(lower(STAGE_LABELS[waitingFor]));
  }
  if (!can(session.role, "publish") || !can(session.role, STAGE_ACTION[last])) return REVIEW_SCREEN.publishRole(STAGE_ROLE[last]);
  return null;
}

function DuplicatePanels({ detail, session, readOnly }: { detail: UnitDetail; session: PageSession; readOnly: boolean }) {
  const dup = detail.duplicate;
  if (!dup) return null;
  const unit = { id: detail.unit.id, title: detail.unit.title };
  const other = { id: dup.other.id, title: dup.other.title };
  if (dup.difference === "conflicting_facts" && !dup.resolution) {
    return <ConflictPanel unit={unit} other={other} allowed={can(session.role, "resolveConflict")} readOnly={readOnly} />;
  }
  const choice = mergeChoice(detail, { personaId: session.personaId, role: session.role });
  if (!choice) return null;
  return (
    <div className="flex flex-col gap-3">
      {dup.resolution ? (
        <Notice>{REVIEW_SCREEN.resolvedNote(dup.resolution.authoritativeUnitId === unit.id ? unit.title : other.title)}</Notice>
      ) : null}
      <MergePanel {...choice} readOnly={readOnly} />
    </div>
  );
}

/** Spec 7.13: tells approvers about a document change affecting this unit, with any suggestion kept beside it. */
function DriftReviewPanel({ info, version, canOpenChange }: { info: DriftReviewInfo; version: number; canOpenChange: boolean }) {
  return (
    <Panel
      title={DRIFT_REVIEW.title}
      id="document-change"
      aside={
        canOpenChange ? (
          <Link
            href={`/studio/drift/${encodeURIComponent(info.alertId)}`}
            className="rounded-sm text-dense font-semibold text-brand-700 hover:text-brand-800 hover:underline"
          >
            {DRIFT_REVIEW.viewChange}
          </Link>
        ) : null
      }
    >
      <div className="flex flex-col gap-3" data-testid="review-drift">
        <Notice>
          {info.pending ? DRIFT_REVIEW.pending(info.sourceTitle, info.fromVersion, info.toVersion) : DRIFT_REVIEW.sourceChangedDraft}
        </Notice>
        {info.pending && info.reflects ? <p className="text-body text-ink-secondary">{DRIFT_REVIEW.proposalHere}</p> : null}
        {info.suggestion ? (
          <div className="flex flex-col gap-2" data-testid="review-suggestion">
            <h3 className="text-body font-semibold text-ink">{DRIFT_REVIEW.suggestionTitle}</h3>
            <DiffView mode="split" before={info.suggestion.before} after={info.suggestion.after} beforeLabel={DRIFT_REVIEW.workingCopy(version)} afterLabel={DRIFT_REVIEW.suggested} />
          </div>
        ) : null}
      </div>
    </Panel>
  );
}

async function ReviewContent({ params }: { params: Promise<{ id: string }> }) {
  const session = await requirePageAccess(APPROVALS);
  const { id } = await params;
  const { wsId, showcase } = await getCurrentWorkspace();
  const detail = await getUnitDetail(wsId, id);
  if (!detail) {
    return <PageHeader title={STUDIO_COMMON.notFoundTitle} description={STUDIO_COMMON.notFound} breadcrumb={crumbs} />;
  }
  const { unit, stage } = detail;
  const publishedCurrent = unit.published?.version === unit.version;
  const before = unit.published ? unitText(unit.published) : "";
  const after = unitText(unit);
  const changed = hasChanges(diffText(before, after));
  const english = unit.language === "es" ? detail.english : null;
  const drift = await driftReviewInfo(wsId, unit);

  return (
    <>
      <PageHeader
        title={unit.title}
        description={unitMeta(unit)}
        breadcrumb={[...crumbs, { label: unit.title }]}
        action={<UnitBadge unit={unit} stage={unit.status === "in_review" ? stage : null} />}
      />
      {showcase ? <ShowcaseNote /> : null}
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(320px,400px)]">
        <div className="flex min-w-0 flex-col gap-6">
          <Panel title={REVIEW_SCREEN.pathTitle} id="path">
            <ApprovalPath
              stages={detail.stages}
              reviews={detail.reviews}
              names={NAMES}
              inReview={unit.status === "in_review"}
              published={publishedCurrent && unit.status === "approved"}
            />
          </Panel>
          {drift ? <DriftReviewPanel info={drift} version={unit.version} canOpenChange={canAny(session.role, ["simulateDrift", "resolveConflict"])} /> : null}
          <Panel title={REVIEW_SCREEN.diffTitle} id="diff">
            {!unit.published ? (
              <p className="text-body text-ink-secondary">{REVIEW_SCREEN.diffNew}</p>
            ) : changed ? (
              <DiffView before={before} after={after} />
            ) : (
              <p className="text-body text-ink-secondary">{REVIEW_SCREEN.diffSame}</p>
            )}
          </Panel>
          <Panel
            title={REVIEW_SCREEN.contentTitle}
            id="content"
            aside={
              can(session.role, "acceptSuggestion") || can(session.role, "editDraft") ? (
                <Link
                  href={`/studio/units/${encodeURIComponent(unit.id)}`}
                  className="rounded-sm text-dense font-semibold text-brand-700 hover:text-brand-800 hover:underline"
                >
                  {REVIEW_SCREEN.openEditor}
                </Link>
              ) : null
            }
          >
            <UnitContentView summary={unit.summary} body={unit.body} />
          </Panel>
          {english ? (
            <Panel title={REVIEW_SCREEN.englishApproved} id="english">
              <UnitContentView summary={english.published?.summary ?? english.summary} body={english.published?.body ?? english.body} />
            </Panel>
          ) : null}
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          <DecisionPanel
            unitId={unit.id}
            stage={unit.status === "in_review" ? stage : null}
            stageLabel={stage ? STAGE_LABELS[stage] : ""}
            blocked={decisionBlock(detail, session)}
            readOnly={showcase}
          />
          <PublishPanel
            unitId={unit.id}
            blocked={publishBlock(detail, session)}
            done={publishedCurrent && unit.status === "approved"}
            readOnly={showcase}
            confirmSourceChange={drift?.needsConfirm ? { label: DRIFT_REVIEW.confirmLabel, help: DRIFT_REVIEW.confirmHelp, publishHelp: DRIFT_REVIEW.publishHelp } : null}
          />
          <DuplicatePanels detail={detail} session={session} readOnly={showcase} />
          <SidePanel detail={detail} />
        </div>
      </div>
    </>
  );
}

/** Spec 7.8 and 8.4 review screen: approval path, diff, unit, decisions, publishing and merge decisions. */
export default function ReviewDetailPage({ params }: PageProps<"/studio/review/[id]">) {
  return (
    <Suspense fallback={<PanelSkeleton rows={2} />}>
      <ReviewContent params={params} />
    </Suspense>
  );
}
