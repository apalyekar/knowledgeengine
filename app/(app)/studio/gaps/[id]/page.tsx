import { StatusPill } from "@/components/status/StatusPill";
import { TRACE_VIEW } from "@/lib/copy/channels";
import type { Metadata } from "next";
import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { TraceTimeline } from "@/components/answer/TraceTimeline";
import { PageHeader } from "@/components/shell/PageHeader";
import { DraftGapButton } from "@/components/studio/DraftGapButton";
import { GapDraftStatus } from "@/components/studio/GapDraftStatus";
import { LocalTime } from "@/components/studio/LocalTime";
import { ShowcaseNote } from "@/components/studio/Notice";
import { EmptyState, Panel, PanelSkeleton } from "@/components/studio/Panel";
import { requirePageAccess } from "@/lib/auth/page";
import { can } from "@/lib/auth/permissions";
import { GAPS_SCREEN } from "@/lib/copy/gaps";
import { NAV } from "@/lib/copy/shell";
import { KB_LABELS, LANGUAGE_LABELS } from "@/lib/copy/studio";
import { getGap } from "@/lib/gaps/gaps";
import { getAnswerTrace } from "@/lib/obs/traceRead";
import { canOpenEditor } from "@/lib/studio/access";
import { getCurrentWorkspace } from "@/lib/workspace/current";

export const metadata: Metadata = { title: GAPS_SCREEN.detailTitle };

/** The newest traces shown on the page; the count above covers all of them. */
const TRACES_SHOWN = 5;

const crumbs = [{ label: NAV.groups.studio }, { label: NAV.items.gaps, href: "/studio/gaps" }];

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-caption font-semibold text-ink-secondary">{label}</dt>
      <dd className="text-body text-ink">{children}</dd>
    </div>
  );
}

async function GapDetail({ params }: { params: Promise<{ id: string }> }) {
  const session = await requirePageAccess(["viewGaps"]);
  const { id } = await params;
  const { wsId, showcase } = await getCurrentWorkspace();
  const gap = await getGap(wsId, id);
  if (!gap) notFound();
  const mayDraft = can(session.role, "draftGap");
  const admin = can(session.role, "viewPlatform");
  const latest = [...gap.traceIds].reverse().slice(0, TRACES_SHOWN);
  const traces = await Promise.all(latest.map((t) => getAnswerTrace(wsId, t)));

  return (
    <>
      <PageHeader title={GAPS_SCREEN.detailTitle} description={GAPS_SCREEN.detailDescription} breadcrumb={[...crumbs, { label: GAPS_SCREEN.detailTitle }]} />
      {showcase ? <ShowcaseNote /> : null}

      <Panel title={GAPS_SCREEN.factsTitle} id="gap-facts">
        <div className="flex flex-col gap-4">
          <p className="text-lead text-ink [overflow-wrap:anywhere]" data-testid="gap-question">
            {gap.questionScrubbed}
          </p>
          <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
            <Fact label={GAPS_SCREEN.columns.kb}>{KB_LABELS[gap.kb]}</Fact>
            <Fact label={GAPS_SCREEN.columns.language}>{LANGUAGE_LABELS[gap.language ?? "en"]}</Fact>
            <Fact label={GAPS_SCREEN.columns.count}>
              <span data-testid="gap-count">{gap.count}</span>
            </Fact>
            <Fact label={GAPS_SCREEN.columns.firstSeen}>
              <LocalTime iso={gap.firstSeen} />
            </Fact>
            <Fact label={GAPS_SCREEN.columns.lastSeen}>
              <LocalTime iso={gap.lastSeen} />
            </Fact>
          </dl>
        </div>
      </Panel>

      <Panel title={GAPS_SCREEN.draftTitle} id="gap-draft">
        <div className="flex flex-col gap-3">
          <p className="text-body text-ink-secondary">
            {!gap.draft ? GAPS_SCREEN.draftNone : gap.draftClosed ? GAPS_SCREEN.draftClosed : gap.draftKind === "note" ? GAPS_SCREEN.draftNote : GAPS_SCREEN.draftAnswer}
          </p>
          {mayDraft ? (
            <DraftGapButton
              gapId={gap.id}
              question={gap.questionScrubbed}
              editor={canOpenEditor(session.role)}
              disabled={showcase}
              variant="primary"
              draft={gap.draft && !gap.draftClosed ? <GapDraftStatus gap={gap} role={session.role} /> : undefined}
              previous={gap.draftClosed ? <GapDraftStatus gap={gap} role={session.role} label={GAPS_SCREEN.lastDraft} /> : undefined}
            />
          ) : (
            <GapDraftStatus gap={gap} role={session.role} />
          )}
        </div>
      </Panel>

      <section aria-labelledby="gap-traces-title" className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <h2 id="gap-traces-title" className="text-section font-semibold text-ink">
            {GAPS_SCREEN.tracesTitle}
          </h2>
          <p className="text-body text-ink-secondary">{GAPS_SCREEN.tracesHelp(latest.length, gap.traceIds.length)}</p>
        </div>
        {latest.length === 0 ? (
          <section className="rounded-lg border border-line bg-surface p-4">
            <EmptyState text={GAPS_SCREEN.traceMissing} />
          </section>
        ) : (
          <ol className="flex flex-col gap-3">
            {latest.map((traceId, i) => {
              const trace = traces[i];
              return (
                <li key={traceId} data-testid="gap-trace">
                  {trace ? (
                    <details open={i === 0} className="group rounded-lg border border-line bg-surface">
                      <summary className="flex min-h-12 cursor-pointer items-center gap-2 rounded-lg px-4 py-2 text-body font-semibold text-ink hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700">
                        <ChevronRight size={16} strokeWidth={1.75} aria-hidden="true" className="shrink-0 transition-transform group-open:rotate-90" />
                        <span>{GAPS_SCREEN.traceLabel(i + 1)}</span>
                        {trace.sample ? <StatusPill tone="info" label={TRACE_VIEW.sample} /> : null}
                        {trace.createdAt ? (
                          <span className="font-normal text-ink-secondary">
                            <LocalTime iso={trace.createdAt} />
                          </span>
                        ) : null}
                      </summary>
                      <div className="flex flex-col gap-3 border-t border-line p-4">
                      <TraceTimeline trace={trace} mode={admin ? "full" : "summary"} />
                      {admin ? (
                        <Link
                          href={`/platform/traces/${encodeURIComponent(traceId)}`}
                          className="self-start rounded-sm text-dense font-semibold text-brand-700 hover:text-brand-800 hover:underline"
                        >
                          {GAPS_SCREEN.openFullTrace}
                          <span className="sr-only">: {GAPS_SCREEN.traceLabel(i + 1)}</span>
                        </Link>
                      ) : null}
                      </div>
                    </details>
                  ) : (
                    <p className="rounded-lg border border-line bg-surface p-4 text-body text-ink-secondary">{GAPS_SCREEN.traceMissing}</p>
                  )}
                </li>
              );
            })}
          </ol>
        )}
      </section>
    </>
  );
}

/** One unanswered question: how often it was asked, its draft and the answer traces behind it (spec 7.17a). */
export default function GapPage({ params }: PageProps<"/studio/gaps/[id]">) {
  return (
    <Suspense fallback={<PanelSkeleton rows={3} />}>
      <GapDetail params={params} />
    </Suspense>
  );
}
