import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { PageHeader } from "@/components/shell/PageHeader";
import { DiffView } from "@/components/studio/DiffView";
import { Notice } from "@/components/studio/Notice";
import { EmptyState, Panel, PanelSkeleton } from "@/components/studio/Panel";
import { SourceDiff } from "@/components/studio/SourceDiff";
import { DataTable, Td, Th, cellLinkClass, rowClass } from "@/components/studio/table";
import { AiLabel, ServingBadge, UnitBadge } from "@/components/studio/UnitBadge";
import { StatusPill } from "@/components/status/StatusPill";
import { requirePageAccess } from "@/lib/auth/page";
import { canAny } from "@/lib/auth/permissions";
import { DRIFT_SCREEN, outcomeText } from "@/lib/copy/drift";
import { NAV } from "@/lib/copy/shell";
import { waitingFor, waitingLine } from "@/lib/studio/waiting";
import { LANGUAGE_LABELS, STUDIO_COMMON } from "@/lib/copy/studio";
import { ALERT_BADGES, getDriftDetail, type AffectedUnit, type DriftDetail, type Proposal } from "@/lib/studio/drift";
import { driftPageTitle } from "@/lib/studio/pageTitles";
import { getCurrentWorkspace } from "@/lib/workspace/current";

export async function generateMetadata({ params }: PageProps<"/studio/drift/[id]">): Promise<Metadata> {
  const { id } = await params;
  return { title: await driftPageTitle(id, DRIFT_SCREEN.title) };
}

const crumbs = [{ label: NAV.groups.studio }, { label: NAV.items.drift, href: "/studio/drift" }];
const APPROVALS = ["approvePeer", "approveLegal", "approveClinical"] as const;
const linkClass = "rounded-sm font-semibold text-brand-700 hover:text-brand-800 hover:underline";

type Links = { unit: boolean; review: boolean; author: boolean };

/** Where this viewer goes next for one unit: the Author opens the unit to submit, approvers open the review. */
function NextStep({ item, links }: { item: AffectedUnit; links: Links }) {
  const { unit } = item;
  if (!unit || unit.status === "retired" || !item.waiting) return null;
  const id = encodeURIComponent(unit.id);
  if (links.review && (unit.status === "in_review" || unit.status === "approved")) {
    return (
      <Link href={`/studio/review/${id}`} className={linkClass}>
        {DRIFT_SCREEN.openReview}
        <span className="sr-only">: {unit.title}</span>
      </Link>
    );
  }
  if (links.unit) {
    return (
      <Link href={`/studio/units/${id}`} className={linkClass}>
        {DRIFT_SCREEN.openUnit}
        <span className="sr-only">: {unit.title}</span>
      </Link>
    );
  }
  return null;
}

function UnitsTable({ detail, links }: { detail: DriftDetail; links: Links }) {
  if (detail.units.length === 0) return <EmptyState text={DRIFT_SCREEN.unitsEmpty} />;
  return (
    <DataTable label={DRIFT_SCREEN.unitsTitle} className="rounded-none border-0">
      <thead>
        <tr>
          <Th>{DRIFT_SCREEN.unitColumns.unit}</Th>
          <Th>{DRIFT_SCREEN.unitColumns.language}</Th>
          <Th>{DRIFT_SCREEN.unitColumns.serving}</Th>
          <Th>{DRIFT_SCREEN.unitColumns.working}</Th>
          <Th>{DRIFT_SCREEN.unitColumns.outcome}</Th>
          <Th>{DRIFT_SCREEN.unitColumns.action}</Th>
        </tr>
      </thead>
      <tbody>
        {detail.units.map((item) => {
          const { unit, outcome } = item;
          const title = unit?.title ?? outcome.title;
          return (
            <tr key={outcome.unitId} className={rowClass} data-testid="affected-unit" data-unit={outcome.unitId} data-kind={outcome.kind}>
              <Td className="min-w-48">
                {unit ? (
                  // Roles that cannot open the editor read the unit in the Knowledge library instead.
                  <Link
                    href={links.unit ? `/studio/units/${encodeURIComponent(unit.id)}` : `/studio/library/${encodeURIComponent(unit.id)}`}
                    className={cellLinkClass}
                  >
                    {title}
                  </Link>
                ) : (
                  <span className="font-semibold [overflow-wrap:anywhere]">{title}</span>
                )}
              </Td>
              <Td className="text-ink-secondary">{LANGUAGE_LABELS[outcome.language]}</Td>
              <Td>{unit?.published ? <ServingBadge unit={unit} /> : <span className="text-ink-secondary">{DRIFT_SCREEN.nothingServed}</span>}</Td>
              <Td>{unit ? <UnitBadge unit={unit} stage={unit.status === "in_review" ? item.stage : null} /> : null}</Td>
              <Td className="min-w-64 text-ink-secondary">
                {outcomeText(outcome)}
                {unit && item.waiting ? (
                  <span className="mt-1 block font-semibold text-ink" data-testid="waiting-for">
                    {waitingLine(waitingFor(unit, item.stage))}
                  </span>
                ) : null}
              </Td>
              <Td className="whitespace-nowrap">
                <NextStep item={item} links={links} />
              </Td>
            </tr>
          );
        })}
      </tbody>
    </DataTable>
  );
}

function ProposalPanel({ proposal, links }: { proposal: Proposal; links: Links }) {
  const { outcome } = proposal;
  const isSuggestion = proposal.kind === "suggestion";
  const id = encodeURIComponent(proposal.unitId);
  return (
    <Panel
      title={isSuggestion ? DRIFT_SCREEN.suggestionFor(proposal.title) : DRIFT_SCREEN.proposalFor(proposal.title)}
      headingLevel={3}
      aside={<AiLabel translated={outcome.kind === "translation_proposed"} />}
    >
      <div className="flex flex-col gap-3" data-testid="proposal" data-unit={proposal.unitId} data-kind={proposal.kind}>
        {outcome.changeSummary ? (
          <p className="text-body text-ink">
            <span className="font-semibold">{DRIFT_SCREEN.changeSummary}: </span>
            {outcome.changeSummary}
          </p>
        ) : null}
        {proposal.superseded ? <Notice>{DRIFT_SCREEN.proposalReplaced}</Notice> : null}
        <DiffView
          mode="split"
          before={proposal.before}
          after={proposal.after}
          beforeLabel={isSuggestion ? DRIFT_SCREEN.workingCopy(proposal.beforeLabelVersion) : DRIFT_SCREEN.publishedVersion(proposal.beforeLabelVersion)}
          afterLabel={isSuggestion ? DRIFT_SCREEN.suggested : DRIFT_SCREEN.proposedVersion(outcome.proposedVersion ?? 0)}
        />
        <div className="flex flex-wrap items-center gap-4">
          {links.author || links.unit ? (
            <Link href={`/studio/units/${id}`} className={linkClass}>
              {DRIFT_SCREEN.openUnit}
              <span className="sr-only">: {proposal.title}</span>
            </Link>
          ) : null}
          {links.review && !isSuggestion ? (
            <Link href={`/studio/review/${id}`} className={linkClass}>
              {DRIFT_SCREEN.openReview}
              <span className="sr-only">: {proposal.title}</span>
            </Link>
          ) : null}
          {links.author && !isSuggestion && !proposal.superseded ? (
            <span className="text-dense text-ink-secondary">{DRIFT_SCREEN.submitHint}</span>
          ) : null}
        </div>
      </div>
    </Panel>
  );
}

async function DriftDetailContent({ params }: { params: Promise<{ id: string }> }) {
  const session = await requirePageAccess(["simulateDrift", "resolveConflict"]);
  const { id } = await params;
  const { wsId } = await getCurrentWorkspace();
  const detail = await getDriftDetail(wsId, id);
  if (!detail) {
    return <PageHeader title={STUDIO_COMMON.notFoundTitle} description={STUDIO_COMMON.notFound} breadcrumb={crumbs} />;
  }
  const { alert } = detail;
  const links: Links = {
    unit: canAny(session.role, ["editDraft", "acceptSuggestion", ...APPROVALS]),
    review: canAny(session.role, APPROVALS),
    author: canAny(session.role, ["editDraft"]),
  };
  const badge = ALERT_BADGES[detail.state];
  const counts = [
    DRIFT_SCREEN.summary.changed(alert.changedSections.length),
    alert.addedSections.length ? DRIFT_SCREEN.summary.added(alert.addedSections.length) : "",
    alert.removedSections.length ? DRIFT_SCREEN.summary.removed(alert.removedSections.length) : "",
    DRIFT_SCREEN.summary.affected(alert.outcomes.length),
    DRIFT_SCREEN.summary.aiCalls(alert.aiCalls),
  ].filter(Boolean);

  return (
    <>
      <PageHeader
        title={DRIFT_SCREEN.detailTitle(detail.sourceTitle)}
        description={DRIFT_SCREEN.versions(alert.fromVersion, alert.toVersion)}
        breadcrumb={[...crumbs, { label: detail.sourceTitle }]}
        action={<StatusPill tone={badge.tone} label={badge.label} />}
      />
      {detail.state === "running" ? <Notice>{DRIFT_SCREEN.runningNote}</Notice> : null}
      {detail.state === "failed" ? <Notice>{DRIFT_SCREEN.failedNote}</Notice> : null}

      <Panel title={DRIFT_SCREEN.summaryTitle}>
        <div className="flex flex-col gap-3">
          <ul className="flex flex-wrap gap-x-6 gap-y-1 text-body text-ink" data-testid="drift-summary">
            {counts.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
          <Notice>{DRIFT_SCREEN.servingNote}</Notice>
        </div>
      </Panel>

      <Panel title={DRIFT_SCREEN.diffTitle} id="source-diff">
        <SourceDiff sections={detail.sections} fromVersion={alert.fromVersion} toVersion={alert.toVersion} />
      </Panel>

      <Panel title={DRIFT_SCREEN.unitsTitle} id="affected-units" bodyClassName="p-0">
        <div className={detail.units.length === 0 ? "p-4" : undefined}>
          <UnitsTable detail={detail} links={links} />
        </div>
      </Panel>

      <section aria-labelledby="proposals-title" className="flex flex-col gap-4">
        <h2 id="proposals-title" className="text-section font-semibold text-ink">
          {DRIFT_SCREEN.proposalsTitle}
        </h2>
        {detail.proposals.length === 0 ? (
          <section className="rounded-lg border border-line bg-surface p-4">
            <EmptyState text={DRIFT_SCREEN.proposalsEmpty} />
          </section>
        ) : (
          detail.proposals.map((p) => <ProposalPanel key={p.unitId} proposal={p} links={links} />)
        )}
      </section>
    </>
  );
}

/** Spec 8.5: the source diff side by side, the affected units with what happened, and each proposed update. */
export default function DriftDetailPage({ params }: PageProps<"/studio/drift/[id]">) {
  return (
    <Suspense fallback={<PanelSkeleton rows={3} />}>
      <DriftDetailContent params={params} />
    </Suspense>
  );
}
