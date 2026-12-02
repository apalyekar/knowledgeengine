import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { CopyText } from "@/components/platform/CopyText";
import { StatTile, UsageMeter } from "@/components/platform/StatTile";
import { TracesTable } from "@/components/platform/TracesTable";
import { PageHeader } from "@/components/shell/PageHeader";
import { EmptyState, Panel, PanelSkeleton } from "@/components/studio/Panel";
import { cellLinkClass } from "@/components/studio/table";
import { requirePageAccess } from "@/lib/auth/page";
import { can } from "@/lib/auth/permissions";
import { PLATFORM_COPY } from "@/lib/copy/platform";
import { NAV } from "@/lib/copy/shell";
import { formatCount } from "@/lib/format";
import { loadTracePage } from "@/lib/platform/lists";
import { loadOverview } from "@/lib/platform/overview";
import { getCurrentWorkspace } from "@/lib/workspace/current";

const C = PLATFORM_COPY.overview;

export const metadata: Metadata = { title: C.title };

const pct = (rate: number) => `${Math.round(rate * 100)}%`;
const usd = (n: number) => (n === 0 ? "$0.00" : n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`);

async function OverviewScreen() {
  // Spec 6.1: platform screens are Admin only. The proxy also sends other roles to their home.
  const session = await requirePageAccess(["viewPlatform"]);
  const { wsId, showcase } = await getCurrentWorkspace();
  const [o, recent] = await Promise.all([loadOverview(wsId), loadTracePage(wsId, 1, 5)]);
  const none = o.questions === 0;

  return (
    <div className="flex flex-col gap-6">
      <section aria-labelledby="overview-tiles" className="flex flex-col gap-2">
        <h2 id="overview-tiles" className="sr-only">
          {C.tilesLabel}
        </h2>
        <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          <StatTile label={C.questions.label} value={formatCount(o.questions)} help={C.questions.help(o.answered, o.abstained)} />
          <StatTile
            label={C.declineRate.label}
            value={o.abstainRate === null ? C.none : pct(o.abstainRate)}
            help={none ? C.noQuestions : C.declineRate.help}
          />
          <StatTile
            label={C.latency.label}
            value={o.p95Ms === null ? C.none : PLATFORM_COPY.traces.seconds(o.p95Ms)}
            help={o.p95Ms === null ? C.noQuestions : C.latency.help(o.timed)}
          />
          <StatTile label={C.cost.label} value={usd(o.estCostUsd)} help={C.cost.help} />
          <StatTile label={C.drift.label} value={formatCount(o.openDriftAlerts)} help={C.drift.help}>
            {o.openDriftAlerts > 0 && can(session.role, "simulateDrift") ? (
              <dd>
                <Link href="/studio/drift" className={cellLinkClass}>
                  {C.drift.link}
                </Link>
              </dd>
            ) : null}
          </StatTile>
          <StatTile label={C.review.label} value={formatCount(o.dueForReview)} help={C.review.help}>
            {o.dueForReview > 0 ? (
              <dd>
                <Link href="/studio/library" className={cellLinkClass}>
                  {C.review.link}
                </Link>
              </dd>
            ) : null}
          </StatTile>
          <StatTile
            label={C.usage.label}
            value={o.usage.presenter ? formatCount(o.usage.workspace) : C.usage.of(o.usage.workspace, o.usage.workspaceCap)}
            help={o.usage.presenter ? C.usage.presenter(o.usage.global, o.usage.globalCap) : C.usage.help(o.usage.global, o.usage.globalCap)}
          >
            {o.usage.presenter ? null : <UsageMeter used={o.usage.workspace} max={o.usage.workspaceCap} label={C.usage.meterLabel} />}
          </StatTile>
        </dl>
        <p className="text-caption text-ink-secondary">{C.dayNote}</p>
      </section>

      <Panel title={C.workspace.title} id="overview-workspace">
        <div className="flex flex-col gap-2">
          <p className="text-dense font-semibold text-ink">{C.workspace.label}</p>
          <CopyText value={wsId} copyLabel={C.workspace.copy} copiedLabel={C.workspace.copied} testId="workspace-id" />
          <p className="text-dense text-ink-secondary">
            {showcase ? C.workspace.showcase : o.usage.presenter ? C.workspace.presenter : C.workspace.help}
          </p>
        </div>
      </Panel>

      <section aria-labelledby="overview-traces" className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          <h2 id="overview-traces" className="text-lead font-semibold text-ink">
            {C.traces.title}
          </h2>
          {recent.total > 0 ? (
            <Link href="/platform/traces" className={cellLinkClass}>
              {C.traces.viewAll}
            </Link>
          ) : null}
        </div>
        {recent.total > 0 ? (
          <TracesTable traces={recent.items} label={C.traces.title} />
        ) : (
          <div className="rounded-lg border border-line bg-surface p-4">
            <EmptyState text={PLATFORM_COPY.traces.empty} />
          </div>
        )}
      </section>
    </div>
  );
}

/** Spec 7.16 and 8.10: today's answer figures, AI usage against the caps and the workspace id. */
export default function OverviewPage() {
  return (
    <>
      <PageHeader title={C.title} description={C.description} breadcrumb={[{ label: NAV.groups.platform }, { label: NAV.items.overview }]} />
      <Suspense fallback={<PanelSkeleton rows={2} />}>
        <OverviewScreen />
      </Suspense>
    </>
  );
}
