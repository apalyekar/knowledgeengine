import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { CircleCheck, OctagonX, TriangleAlert } from "lucide-react";
import { ICON_INLINE } from "@/components/shell/icons";
import { PageHeader } from "@/components/shell/PageHeader";
import { EmptyState, Panel, PanelSkeleton } from "@/components/studio/Panel";
import { OfflinePill, UnitBadge } from "@/components/studio/UnitBadge";
import { StatusPill } from "@/components/status/StatusPill";
import { requirePageAccess } from "@/lib/auth/page";
import { CHECK_LABELS } from "@/lib/copy/checks";
import { NAV } from "@/lib/copy/shell";
import { CLASS_LABELS, KB_LABELS, SOURCES_SCREEN, STUDIO_COMMON, TYPE_LABELS } from "@/lib/copy/studio";
import { CHECK_ORDER } from "@/lib/studio/checks";
import { getSourceDetail, type SourceDetail, type UnitIssue } from "@/lib/studio/data";
import { sourceBadge, unitBadge } from "@/lib/studio/status";
import type { Role } from "@/lib/auth/personas";
import { canOpenEditor, unitHref } from "@/lib/studio/access";
import { buttonVariants } from "@/components/ui/button";
import { mergeRefusal } from "@/lib/governance/merge";
import type { Actor } from "@/lib/governance/common";
import type { CheckKey } from "@/lib/studio/checks";
import { RemoveDocument } from "@/components/studio/RemoveDocument";
import { Notice } from "@/components/studio/Notice";
import { can } from "@/lib/auth/permissions";
import { planSourceRemoval } from "@/lib/governance/sources";
import { getCurrentWorkspace } from "@/lib/workspace/current";
import { sourcePageTitle } from "@/lib/studio/pageTitles";

export async function generateMetadata({ params }: PageProps<"/studio/sources/[id]">): Promise<Metadata> {
  const { id } = await params;
  return { title: await sourcePageTitle(id, SOURCES_SCREEN.title) };
}

const crumbs = [{ label: NAV.groups.studio }, { label: NAV.items.sources, href: "/studio/sources" }];

const checkLabel = (check: string) => (CHECK_LABELS as Record<string, string>)[check] ?? check;
const FOCUS = "rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700";

/** What one issue says in the units list: the duplicate by title and similarity, else the check that needs work. */
function issueText(i: UnitIssue): string {
  const text = i.duplicate
    ? (i.duplicate.conflicting ? SOURCES_SCREEN.factsDiffer : SOURCES_SCREEN.possibleDuplicate)(i.duplicate.otherTitle, i.duplicate.similarity)
    : (i.status === "fail" ? SOURCES_SCREEN.failingCheck : SOURCES_SCREEN.warningCheck)(checkLabel(i.check));
  return i.language === "es" ? `${SOURCES_SCREEN.spanishPrefix}: ${text}` : text;
}

/**
 * One row of Needs your attention: what to do first, why, and the action that takes the viewer there. A merge
 * that the viewer's role may not make (scripts need Legal, legal and clinical pieces their approver) says who
 * decides, with the same rule as the merge route.
 */
function attentionRow(i: UnitIssue, actor: Actor): { text: string; action: string; href: string } {
  const A = SOURCES_SCREEN.attention;
  const editor = canOpenEditor(actor.role);
  const base = unitHref(actor.role, i.unitId);
  const at = (anchor: string) => (editor ? `${base}#${anchor}` : base);
  const d = i.duplicate;
  if (d) {
    if (d.conflicting && !d.resolved) return { text: A.conflict(d.otherTitle, d.similarity), action: editor ? SOURCES_SCREEN.reviewConflict : SOURCES_SCREEN.openUnit, href: at("panel-checks") };
    const refusal = mergeRefusal(actor, d.pair, d.conflicting);
    if (refusal === null) return { text: A.merge(d.otherTitle, d.similarity), action: editor ? SOURCES_SCREEN.reviewMerge : SOURCES_SCREEN.openUnit, href: at("merge") };
    const script = d.pair.some((u) => u.type === "script");
    const text =
      script ? A.legalScript(d.otherTitle, d.similarity)
      : refusal === "approveLegal" ? A.legalMerge(d.otherTitle, d.similarity)
      : refusal === "approveClinical" ? A.clinicalMerge(d.otherTitle, d.similarity)
      : A.authorMerge(d.otherTitle, d.similarity);
    return { text, action: editor ? SOURCES_SCREEN.viewPair : SOURCES_SCREEN.openUnit, href: at("merge") };
  }
  const text = (i.status === "fail" ? A.failing : A.warning)(checkLabel(i.check), i.detail);
  return { text, action: editor ? SOURCES_SCREEN.openChecks : SOURCES_SCREEN.openUnit, href: at("panel-checks") };
}

function AttentionPanel({ issues, actor }: { issues: UnitIssue[]; actor: Actor }) {
  if (issues.length === 0) return null;
  return (
    <Panel title={SOURCES_SCREEN.attentionTitle} id="attention">
      <div className="flex flex-col gap-3">
        <p className="text-body text-ink" data-testid="next-step">{SOURCES_SCREEN.nextStep}</p>
        <ul aria-label={SOURCES_SCREEN.attentionLabel} className="flex flex-col divide-y divide-line" data-testid="attention">
          {issues.map((i) => {
            const row = attentionRow(i, actor);
            const Icon = i.status === "fail" ? OctagonX : TriangleAlert;
            return (
              <li key={`${i.unitId}-${i.check}`} data-testid="attention-item" data-unit={i.unitId} data-check={i.check} className="flex flex-wrap items-start gap-x-4 gap-y-2 py-3">
                <Icon {...ICON_INLINE} className={`mt-1 shrink-0 ${i.status === "fail" ? "text-danger" : "text-warning"}`} />
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="text-body font-semibold text-ink">{i.language === "es" ? SOURCES_SCREEN.attention.spanish(i.unitTitle) : i.unitTitle}</span>
                  <span className="text-dense text-ink-secondary">{row.text}</span>
                </div>
                <Link href={row.href} className={buttonVariants({ variant: "secondary", size: "sm" })} data-testid="attention-action">
                  {row.action}
                </Link>
              </li>
            );
          })}
        </ul>
      </div>
    </Panel>
  );
}

function ReadinessPanel({ readiness, sourceId }: { readiness: SourceDetail["readiness"]; sourceId: string }) {
  return (
    <Panel title={SOURCES_SCREEN.readinessTitle}>
      {readiness.checked === 0 ? (
        <p className="text-body text-ink-secondary">{SOURCES_SCREEN.readinessEmpty}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line" data-testid="source-readiness">
          {CHECK_ORDER.map((check) => {
            const c = readiness.byCheck[check];
            const [Icon, tone, text] =
              c.fail > 0
                ? [OctagonX, "text-danger", SOURCES_SCREEN.failing(c.fail)]
                : c.warn > 0
                  ? [TriangleAlert, "text-warning", SOURCES_SCREEN.warning(c.warn)]
                  : [CircleCheck, "text-success", SOURCES_SCREEN.allPass];
            const extra = check === "phi" && readiness.masked !== null ? `, ${SOURCES_SCREEN.masked(readiness.masked)}` : "";
            const row = (
              <>
                <Icon {...ICON_INLINE} className={`shrink-0 ${tone}`} />
                <span className="flex-1 text-body text-ink">{CHECK_LABELS[check]}</span>
                <span className="text-dense text-ink-secondary">
                  {text}
                  {extra}
                </span>
              </>
            );
            // A check with warnings or failures filters the pieces below to the affected ones.
            return (
              <li key={check} data-check={check}>
                {c.fail > 0 || c.warn > 0 ? (
                  <Link
                    href={`/studio/sources/${encodeURIComponent(sourceId)}?check=${check}#source-units`}
                    aria-label={`${CHECK_LABELS[check]}: ${text}. ${SOURCES_SCREEN.filterBy(CHECK_LABELS[check])}`}
                    className={`flex items-center gap-2 py-2 hover:bg-hover ${FOCUS}`}
                    data-testid="readiness-filter"
                  >
                    {row}
                  </Link>
                ) : (
                  <div className="flex items-center gap-2 py-2">{row}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}

function SourceText({ detail, role }: { detail: SourceDetail; role: Role }) {
  const v = detail.version;
  if (!v || !v.scrubbedText) {
    return (
      <Panel title={SOURCES_SCREEN.textTitle}>
        <p className="text-body text-ink-secondary">{SOURCES_SCREEN.textEmpty}</p>
      </Panel>
    );
  }
  const text = v.scrubbedText;
  const sections = [...v.sections].sort((a, b) => a.startOffset - b.startOffset);
  const blocks: { key: string; text: string; units?: { id: string; title: string }[] }[] = [];
  let cursor = 0;
  for (const s of sections) {
    if (s.startOffset > cursor) blocks.push({ key: `gap${cursor}`, text: text.slice(cursor, s.startOffset) });
    const start = Math.max(s.startOffset, cursor);
    if (s.endOffset > start) blocks.push({ key: s.id, text: text.slice(start, s.endOffset), units: detail.sectionUnits[s.id] });
    cursor = Math.max(cursor, s.endOffset);
  }
  if (cursor < text.length) blocks.push({ key: `gap${cursor}`, text: text.slice(cursor) });

  return (
    <Panel title={SOURCES_SCREEN.textTitle}>
      <p className="mb-3 text-dense text-ink-secondary">{SOURCES_SCREEN.textHelp}</p>
      <div className="flex max-h-[640px] flex-col gap-1 overflow-y-auto" data-testid="source-text">
        {blocks
          .filter((b) => b.text.trim() !== "")
          .map((b) =>
            b.units?.length ? (
              <div key={b.key} className="rounded-md bg-brand-50 px-3 py-2" data-section={b.key}>
                <p className="text-dense whitespace-pre-wrap text-ink">{b.text.trim()}</p>
                <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="text-caption text-ink-secondary">{SOURCES_SCREEN.sectionUnits}:</span>
                  {b.units.map((u) => (
                    <Link
                      key={u.id}
                      href={unitHref(role, u.id)}
                      className="rounded-sm text-caption font-semibold text-brand-800 underline underline-offset-2 hover:text-brand-700"
                    >
                      {u.title}
                    </Link>
                  ))}
                </div>
              </div>
            ) : (
              <p key={b.key} className="px-3 py-2 text-dense whitespace-pre-wrap text-ink-secondary">
                {b.text.trim()}
              </p>
            ),
          )}
      </div>
    </Panel>
  );
}

async function SourceContent({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requirePageAccess(["ingest", "retireSource"]);
  const { id } = await params;
  const checkParam = (await searchParams).check;
  const filter = typeof checkParam === "string" && checkParam in CHECK_LABELS ? (checkParam as CheckKey) : null;
  const { wsId, showcase } = await getCurrentWorkspace();
  const detail = await getSourceDetail(wsId, id);
  if (!detail) {
    return (
      <>
        <PageHeader title={STUDIO_COMMON.notFoundTitle} description={STUDIO_COMMON.notFound} breadcrumb={crumbs} />
      </>
    );
  }
  const { source, version, units, attention } = detail;
  const removed = source.status === "retired";
  const actor: Actor = { personaId: session.personaId, role: session.role };
  // Strictly true: Needs attention only while something on this page needs action (or the upload itself stopped
  // before any checks ran), and then it links to the list of what to do.
  const attentionShown = !removed && attention.length > 0;
  const badge = attentionShown
    ? sourceBadge("needs_attention")
    : sourceBadge(source.status, { checked: detail.readiness.checked, fails: 0, warns: 0 });
  const shownUnits = filter ? units.filter((u) => u.issues.some((i) => i.check === filter)) : units;
  const plan = removed ? null : await planSourceRemoval(wsId, id);
  // Disclaimers a removal kept serving still use the document; the note says why.
  const heldAfterRemoval = removed ? units.filter((u) => u.type === "script").reduce((n, u) => n + 1 + (u.spanish ? 1 : 0), 0) : 0;
  const versionText = source.currentVersion > 0 ? STUDIO_COMMON.versionLong(source.currentVersion) : "";
  return (
    <>
      <PageHeader
        title={source.title}
        description={[KB_LABELS[source.kb], versionText].filter(Boolean).join(", ")}
        breadcrumb={[...crumbs, { label: source.title }]}
        action={
          attentionShown ? (
            <Link href="#attention" className={FOCUS} data-testid="attention-badge">
              <StatusPill tone={badge.tone} label={badge.label} />
            </Link>
          ) : (
            <StatusPill tone={badge.tone} label={badge.label} />
          )
        }
      />
      {attentionShown ? (
        <div className="mb-6">
          <AttentionPanel issues={attention} actor={actor} />
        </div>
      ) : null}
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="flex min-w-0 flex-col gap-6 lg:col-span-2">
          <Panel title={SOURCES_SCREEN.diagnosisTitle}>
            <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
              <div>
                <dt className="text-caption text-ink-secondary">{SOURCES_SCREEN.docType}</dt>
                <dd className="text-body text-ink">{source.diagnosis.docType}</dd>
              </div>
              <div>
                <dt className="text-caption text-ink-secondary">{SOURCES_SCREEN.quality}</dt>
                <dd className="text-body text-ink">{SOURCES_SCREEN.qualityLabels[source.diagnosis.quality]}</dd>
              </div>
              <div>
                <dt className="text-caption text-ink-secondary">{SOURCES_SCREEN.sourceOfRecord}</dt>
                <dd className="text-body text-ink">
                  {source.sourceOfRecord.reference ? (
                    <span>{source.sourceOfRecord.reference}</span>
                  ) : (
                    <span className="text-ink-secondary">{SOURCES_SCREEN.noSourceOfRecord}</span>
                  )}
                </dd>
              </div>
              <div>
                <dt className="text-caption text-ink-secondary">{SOURCES_SCREEN.issues}</dt>
                <dd className="text-body text-ink">
                  {source.diagnosis.issues.length ? source.diagnosis.issues.join("; ") : SOURCES_SCREEN.noIssues}
                </dd>
              </div>
            </dl>
          </Panel>
          <SourceText detail={detail} role={session.role} />
        </div>
        <div className="flex min-w-0 flex-col gap-6">
          {removed ? <Notice>{heldAfterRemoval ? SOURCES_SCREEN.removedNoteHeld(heldAfterRemoval) : SOURCES_SCREEN.removedNote}</Notice> : null}
          <ReadinessPanel readiness={detail.readiness} sourceId={id} />
          {!removed && plan && can(session.role, "retireSource") ? (
            <RemoveDocument sourceId={id} title={source.title} retire={plan.retire.length} keep={plan.keep.length} drafts={plan.drafts} held={plan.held.length} readOnly={showcase} />
          ) : null}
        </div>
      </div>
      <Panel title={SOURCES_SCREEN.unitsTitle} bodyClassName="p-0" id="source-units-panel">
        {filter ? (
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-4 py-2 text-dense text-ink-secondary" data-testid="units-filter">
            {SOURCES_SCREEN.filterNote(CHECK_LABELS[filter])}
            <Link href={`/studio/sources/${encodeURIComponent(id)}#source-units`} className={`font-semibold text-brand-700 underline underline-offset-2 hover:text-brand-800 ${FOCUS}`}>
              {SOURCES_SCREEN.showAll}
            </Link>
          </p>
        ) : null}
        {units.length === 0 ? (
          <div className="p-4">
            <EmptyState text={version ? SOURCES_SCREEN.unitsEmpty : SOURCES_SCREEN.textEmpty} />
          </div>
        ) : (
          <ul className="scroll-mt-20 divide-y divide-line" data-testid="source-units" id="source-units">
            {shownUnits.map((u) => (
              <li key={u.id} data-unit={u.id} data-issues={u.issues.length} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 hover:bg-hover">
                <span className="w-16 shrink-0 text-dense text-ink-secondary">{TYPE_LABELS[u.type]}</span>
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex min-w-0 items-center gap-1.5">
                    {u.issues.length ? (
                      u.issues.some((i) => i.status === "fail") ? (
                        <OctagonX {...ICON_INLINE} className="shrink-0 text-danger" />
                      ) : (
                        <TriangleAlert {...ICON_INLINE} className="shrink-0 text-warning" />
                      )
                    ) : null}
                    {u.issues.length ? <span className="sr-only">{SOURCES_SCREEN.issueMarker}: </span> : null}
                    <Link href={unitHref(session.role, u.id)} className="truncate rounded-sm text-body font-semibold text-brand-700 hover:text-brand-800 hover:underline">
                      {u.title}
                    </Link>
                  </span>
                  <span className="text-caption text-ink-secondary">
                    {[
                      u.regulatedClass !== "none" ? CLASS_LABELS[u.regulatedClass] : "",
                      u.spanish ? SOURCES_SCREEN.spanishStatus(unitBadge(u.spanish).label) : "",
                      ...u.issues.map(issueText),
                    ]
                      .filter(Boolean)
                      .join(", ")}
                  </span>
                </div>
                <span className="inline-flex flex-wrap gap-1">
                  <UnitBadge unit={u} stage={u.stage} />
                  {u.status === "approved" && u.published?.version === u.version ? null : <OfflinePill unit={u} />}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </>
  );
}

/** Spec 8.2 source detail: diagnosis, readiness, scrubbed text with highlights linking to units, extracted units. */
export default function SourceDetailPage({ params, searchParams }: PageProps<"/studio/sources/[id]">) {
  return (
    <Suspense fallback={<PanelSkeleton rows={2} />}>
      <SourceContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}
