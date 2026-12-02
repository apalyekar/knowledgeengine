"use client";

import { useState } from "react";
import Link from "next/link";
import { unitText } from "@/lib/checks/text";
import type { Role } from "@/lib/auth/personas";
import { ROLE_LABELS } from "@/lib/copy/shell";
import { SIDE_PANEL, STUDIO_COMMON } from "@/lib/copy/studio";
import { buildHistory, historyLabel } from "@/lib/studio/history";
import type { UnitDetail } from "@/lib/studio/data";
import { Button } from "@/components/ui/button";
import { CheckList } from "../CheckList";
import { DiffView } from "../DiffView";
import { LocalTime } from "../LocalTime";
import { Panel } from "../Panel";
import { UnitBadge } from "../UnitBadge";

type SidePanelProps = {
  detail: UnitDetail;
  /** Where the merge decision is made, when the viewer may open the review screen. */
  reviewHref?: string;
  /** Hide the activity log, for example when the review screen shows it elsewhere. */
  showActivity?: boolean;
  /** Intent tags: the review screen shows them here; the editor shows them once, in the form. */
  showIntents?: boolean;
};

const linkClass = "rounded-sm font-semibold text-brand-700 hover:text-brand-800 hover:underline";

/**
 * Spec 7.7 side panel on every unit: readiness checks, AI rationale and confidence, intent tags, version
 * history with diff, linked units, Spanish variant status and the activity log.
 */
export function SidePanel({ detail, reviewHref, showActivity = true, showIntents = true }: SidePanelProps) {
  const { unit } = detail;
  const [compare, setCompare] = useState<number | null>(null);
  const ai = unit.origin !== "human_authored";
  const spanish = detail.variants.find((v) => v.language === "es");

  return (
    <aside aria-label={SIDE_PANEL.label} className="flex min-w-0 flex-col gap-4">
      <Panel title={SIDE_PANEL.checksTitle} id="panel-checks">
        <CheckList
          checks={detail.checks}
          ranAt={detail.checkRun?.ranAt}
          unitTitle={unit.title}
          reviewMergeHref={detail.duplicate ? reviewHref : undefined}
        />
      </Panel>

      {/* Only for AI drafted or translated units; a unit a person wrote has no AI explanation. */}
      {ai ? (
        <Panel
          title={SIDE_PANEL.aiTitle}
          id="panel-ai"
          aside={
            <span
              title={SIDE_PANEL.aiLabelTooltip}
              className="inline-flex h-6 items-center rounded-md border border-line bg-surface px-2 text-caption font-semibold text-ink-secondary"
            >
              {SIDE_PANEL.aiLabel}
              <span className="sr-only">. {SIDE_PANEL.aiLabelTooltip}</span>
            </span>
          }
        >
          <div className="flex flex-col gap-1">
            <p className="text-body text-ink">{unit.aiRationale}</p>
            <p className="text-dense text-ink-secondary tabular-nums">{SIDE_PANEL.confidence(Math.round(unit.aiConfidence * 100))}</p>
          </div>
        </Panel>
      ) : null}

      {showIntents ? (
        <Panel title={SIDE_PANEL.intentsTitle} id="panel-intents">
          {detail.intents.length ? (
            <div className="flex flex-col gap-2">
              <ul className="flex flex-wrap gap-2">
                {detail.intents.map((i) => (
                  <li key={i.id} className="inline-flex h-6 items-center rounded-md border border-line bg-canvas px-2 text-caption font-semibold text-ink-secondary">
                    {i.label}
                  </li>
                ))}
              </ul>
              {ai ? <p className="text-caption text-ink-muted">{SIDE_PANEL.intentsNote}</p> : null}
            </div>
          ) : (
            <p className="text-body text-ink-secondary">{SIDE_PANEL.intentsEmpty}</p>
          )}
        </Panel>
      ) : null}

      <Panel title={unit.language === "en" ? SIDE_PANEL.spanishTitle : SIDE_PANEL.englishTitle} id="panel-variant">
        {unit.language === "en" ? (
          spanish ? (
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Link href={`/studio/units/${encodeURIComponent(spanish.id)}`} className={`${linkClass} text-body`}>
                  {spanish.title}
                </Link>
                <UnitBadge unit={spanish} />
              </div>
              <p className="text-dense text-ink-secondary">
                {spanish.version >= unit.version
                  ? SIDE_PANEL.spanishCurrent(spanish.version)
                  : SIDE_PANEL.spanishBehind(spanish.version, unit.version)}
              </p>
            </div>
          ) : (
            <p className="text-body text-ink-secondary">{SIDE_PANEL.spanishNone}</p>
          )
        ) : detail.english ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Link href={`/studio/units/${encodeURIComponent(detail.english.id)}`} className={`${linkClass} text-body`}>
              {detail.english.title}
            </Link>
            <UnitBadge unit={detail.english} />
          </div>
        ) : (
          <p className="text-body text-ink-secondary">{SIDE_PANEL.englishNone}</p>
        )}
      </Panel>

      <Panel title={SIDE_PANEL.edgesTitle} id="panel-edges">
        {detail.edges.length === 0 ? (
          <p className="text-body text-ink-secondary">{SIDE_PANEL.edgesEmpty}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {detail.edges.map((e) => (
              <li key={`${e.id}${e.direction}`} className="flex flex-col">
                <span className="text-caption text-ink-secondary">
                  {e.direction === "out" ? SIDE_PANEL.edgeLabels[e.type] : SIDE_PANEL.edgeIncoming[e.type]}
                </span>
                {e.other ? (
                  <Link href={`/studio/units/${encodeURIComponent(e.other.id)}`} className={`${linkClass} text-body`}>
                    {e.other.title}
                  </Link>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel title={SIDE_PANEL.sourcesTitle} id="panel-sources">
        {detail.excerpts.length === 0 ? (
          <p className="text-body text-ink-secondary">{SIDE_PANEL.sourcesEmpty}</p>
        ) : (
          <ul className="flex flex-col gap-3">
            {detail.excerpts.map((x) => (
              <li key={`${x.sourceId}${x.sectionId}`} className="flex flex-col gap-1">
                <span className="text-caption font-semibold text-ink-secondary">
                  {x.sourceTitle}: {x.heading}
                </span>
                <p className="max-h-40 overflow-y-auto rounded-md bg-brand-50 px-3 py-2 text-dense whitespace-pre-wrap text-ink">{x.text}</p>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <HistoryPanel detail={detail} showActivity={showActivity} compare={compare} setCompare={setCompare} />
    </aside>
  );
}

function EventItem({ a }: { a: UnitDetail["activity"][number] }) {
  return (
    <li data-action={a.action} className="flex flex-col gap-0.5 py-1.5">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="text-dense font-semibold text-ink">{historyLabel(a.action)}</span>
        <span className="text-dense text-ink-secondary">
          {a.actorName}
          {ROLE_LABELS[a.actorRole as Role] ? `, ${ROLE_LABELS[a.actorRole as Role]}` : ""}
        </span>
        <span className="ml-auto text-caption text-ink-muted">
          <LocalTime iso={a.at} />
        </span>
      </div>
      {a.comment ? <p className="text-dense text-ink-secondary">{a.comment}</p> : null}
    </li>
  );
}

/**
 * The unit's History (decision log 2026-12-01): one group per version, newest first, with its status, a Compare
 * button for earlier versions, and the audit events about it in time order. Without activity (showActivity
 * false) the versions show on their own.
 */
function HistoryPanel({
  detail,
  showActivity,
  compare,
  setCompare,
}: {
  detail: UnitDetail;
  showActivity: boolean;
  compare: number | null;
  setCompare: (v: number | null) => void;
}) {
  const { unit } = detail;
  const history = buildHistory(detail.versions, showActivity ? detail.activity : [], {
    version: unit.version,
    publishedVersion: unit.published?.version ?? null,
    createdAt: unit.createdAt,
    updatedAt: unit.updatedAt,
    publishedAt: unit.published?.publishedAt ?? null,
  });
  const compared = detail.versions.find((v) => v.version === compare);
  if (history.groups.length === 0 && history.other.length === 0) {
    return (
      <Panel title={SIDE_PANEL.historyTitle} id="panel-history">
        <p className="text-body text-ink-secondary">{SIDE_PANEL.historyEmpty}</p>
      </Panel>
    );
  }
  return (
    <Panel title={SIDE_PANEL.historyTitle} id="panel-history">
      <div className="flex flex-col gap-3" data-testid="activity">
        <ol className="flex flex-col divide-y divide-line">
          {history.groups.map((g) => (
            <li key={g.version} className="flex flex-col gap-1 py-2" data-testid="history-version" data-version={g.version} data-status={g.status}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-dense font-medium text-ink">{STUDIO_COMMON.version(g.version)}</span>
                <span className={g.status === "published" ? "text-caption font-semibold text-success" : "text-caption font-semibold text-ink-secondary"}>
                  {SIDE_PANEL.historyStatus[g.status]}
                </span>
                <span className="ml-auto text-caption text-ink-muted">
                  <LocalTime iso={g.createdAt} />
                </span>
              </div>
              <p className="text-dense text-ink-secondary">{g.changeSummary || SIDE_PANEL.noChangeSummary}</p>
              {g.version !== unit.version && detail.versions.some((v) => v.version === g.version) ? (
                <Button
                  variant="link"
                  size="sm"
                  className="self-start text-dense"
                  aria-expanded={compare === g.version}
                  onClick={() => setCompare(compare === g.version ? null : g.version)}
                >
                  {compare === g.version ? SIDE_PANEL.hideCompare : SIDE_PANEL.compare(g.version)}
                </Button>
              ) : null}
              {compared && compare === g.version ? <DiffView before={unitText(compared)} after={unitText(unit)} /> : null}
              {g.events.length ? <ol className="flex flex-col border-l-2 border-line pl-3">{g.events.map((a) => <EventItem key={a.id} a={a} />)}</ol> : null}
            </li>
          ))}
          {history.other.length ? (
            <li className="flex flex-col gap-1 py-2" data-testid="history-other">
              <span className="text-dense font-semibold text-ink">{SIDE_PANEL.otherActivity}</span>
              <ol className="flex flex-col border-l-2 border-line pl-3">{history.other.map((a) => <EventItem key={a.id} a={a} />)}</ol>
            </li>
          ) : null}
        </ol>
      </div>
    </Panel>
  );
}
