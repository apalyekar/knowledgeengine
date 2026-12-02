import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { PageHeader } from "@/components/shell/PageHeader";
import { Pagination } from "@/components/shell/Pagination";
import { LocalTime } from "@/components/studio/LocalTime";
import { ShowcaseNote } from "@/components/studio/Notice";
import { EmptyState, Panel, PanelSkeleton } from "@/components/studio/Panel";
import { DriftGuide } from "@/components/studio/DriftGuide";
import { SimulateDrift } from "@/components/studio/SimulateDrift";
import { DataTable, Td, Th, cellLinkClass, rowClass } from "@/components/studio/table";
import { StatusPill } from "@/components/status/StatusPill";
import { requirePageAccess } from "@/lib/auth/page";
import { can } from "@/lib/auth/permissions";
import { DRIFT_SCREEN } from "@/lib/copy/drift";
import { NAV } from "@/lib/copy/shell";
import { STUDIO_COMMON } from "@/lib/copy/studio";
import { listPageSize } from "@/lib/pageSize";
import { pageHref, pageParam, paginate } from "@/lib/paging";
import { ALERT_BADGES, listDrift } from "@/lib/studio/drift";
import { getCurrentWorkspace } from "@/lib/workspace/current";

export const metadata: Metadata = { title: DRIFT_SCREEN.title };

async function DriftContent({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requirePageAccess(["simulateDrift", "resolveConflict"]);
  const { wsId, showcase } = await getCurrentWorkspace();
  const params = await searchParams;
  const { alerts, sources } = await listDrift(wsId);
  const alertPage = paginate(alerts, pageParam(params.page), await listPageSize());
  const maySimulate = can(session.role, "simulateDrift");

  return (
    <>
      {showcase ? <ShowcaseNote /> : null}
      {maySimulate ? <DriftGuide latestChangeHref={alerts[0] ? `/studio/drift/${encodeURIComponent(alerts[0].id)}` : undefined} /> : null}
      <Panel title={DRIFT_SCREEN.simulateTitle}>
        <div className="flex flex-col gap-4">
          <p className="text-body text-ink-secondary">{DRIFT_SCREEN.simulateHelp}</p>
          {!maySimulate ? (
            <p className="text-body text-ink-secondary">{DRIFT_SCREEN.simulateRole}</p>
          ) : sources.length === 0 ? (
            <EmptyState text={DRIFT_SCREEN.noSimulation} />
          ) : (
            <ul className="flex flex-col divide-y divide-line">
              {sources.map((s) => (
                <li key={s.id} className="flex flex-col gap-3 py-3 first:pt-0 last:pb-0">
                  <p className="text-body text-ink">
                    <span className="font-semibold">{s.title}</span>
                    <span className="text-ink-secondary">, {STUDIO_COMMON.versionLong(s.version)}</span>
                  </p>
                  <p className="text-dense text-ink-secondary">
                    {s.pending ? DRIFT_SCREEN.pendingVersion(s.pending.fromVersion, s.pending.toVersion) : DRIFT_SCREEN.sampleUpdate}
                  </p>
                  <SimulateDrift sourceId={s.id} sourceTitle={s.title} disabled={showcase} canPreview={!!s.pending} />
                </li>
              ))}
            </ul>
          )}
        </div>
      </Panel>

      <section aria-labelledby="drift-alerts-title" className="flex flex-col gap-3">
        <h2 id="drift-alerts-title" className="scroll-mt-20 text-section font-semibold text-ink">
          {DRIFT_SCREEN.alertsTitle}
        </h2>
        {alerts.length === 0 ? (
          <section className="rounded-lg border border-line bg-surface p-4">
            <EmptyState text={DRIFT_SCREEN.empty} />
          </section>
        ) : (
          <DataTable label={DRIFT_SCREEN.alertsTitle}>
            <thead>
              <tr>
                <Th>{DRIFT_SCREEN.columns.source}</Th>
                <Th>{DRIFT_SCREEN.columns.versions}</Th>
                <Th align="right">{DRIFT_SCREEN.columns.affected}</Th>
                <Th>{DRIFT_SCREEN.columns.waiting}</Th>
                <Th>{DRIFT_SCREEN.columns.status}</Th>
                <Th>{DRIFT_SCREEN.columns.detected}</Th>
              </tr>
            </thead>
            <tbody>
              {alertPage.items.map((a) => {
                const badge = ALERT_BADGES[a.state];
                return (
                  <tr key={a.id} className={rowClass} data-testid="drift-row" data-alert={a.id}>
                    <Td>
                      <Link href={`/studio/drift/${encodeURIComponent(a.id)}`} className={cellLinkClass}>
                        {a.sourceTitle}
                      </Link>
                    </Td>
                    <Td className="text-ink-secondary">{DRIFT_SCREEN.versions(a.fromVersion, a.toVersion)}</Td>
                    <Td align="right">{a.outcomes.length}</Td>
                    <Td className="text-ink-secondary">
                      <span data-testid="drift-waiting">{a.waitingSummary}</span>
                    </Td>
                    <Td>
                      <StatusPill tone={badge.tone} label={badge.label} />
                    </Td>
                    <Td className="text-ink-secondary">
                      <LocalTime iso={a.createdAt} />
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </DataTable>
        )}
        <Pagination paging={alertPage} label={DRIFT_SCREEN.alertsTitle} hrefFor={(p) => `${pageHref("/studio/drift", params, p)}#drift-alerts-title`} />
      </section>
    </>
  );
}

/** Spec 8.5: document changes, the pieces they affect, and Preview changes and Compare and draft updates for newer versions. */
export default function DriftPage({ searchParams }: PageProps<"/studio/drift">) {
  return (
    <>
      <PageHeader
        title={DRIFT_SCREEN.title}
        description={DRIFT_SCREEN.description}
        breadcrumb={[{ label: NAV.groups.studio }, { label: NAV.items.drift }]}
      />
      <Suspense fallback={<PanelSkeleton rows={2} />}>
        <DriftContent searchParams={searchParams} />
      </Suspense>
    </>
  );
}
