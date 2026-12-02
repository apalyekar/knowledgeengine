"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { X } from "lucide-react";
import { ICON_INLINE } from "@/components/shell/icons";
import { StatusPill, type StatusTone } from "@/components/status/StatusPill";
import { inputClass, selectClass } from "@/components/studio/fields";
import { EmptyState } from "@/components/studio/Panel";
import { Button, buttonVariants } from "@/components/ui/button";
import { GRAPH_SCREEN as G } from "@/lib/copy/graph";
import { LANGUAGE_LABELS, TYPE_LABELS, UNIT_BADGES } from "@/lib/copy/studio";
import {
  CONSUMER_STATUS_FILTERS,
  DASHED_EDGES,
  DEFAULT_FILTERS,
  EDGE_TYPES,
  STATUS_FILTERS,
  docNodeId,
  filtersToShow,
  isDocNode,
  linksOf,
  searchPieces,
  selectGraph,
  type EdgeType,
  type GraphData,
  type GraphFilters,
  type GraphLink,
  type GraphPiece,
  type LanguageFilter,
  type LinkType,
  type ServingState,
  type StatusFilter,
} from "@/lib/studio/graph";
import { cn } from "@/lib/utils";
import { LINK_COLORS, TYPE_COLORS } from "./style";

/** The drawing and its libraries load only on this screen, in the browser (decision log 2026-12-01). */
const GraphCanvas = dynamic(() => import("./GraphCanvas"), {
  ssr: false,
  loading: () => (
    <div aria-busy="true" className="h-[min(70vh,640px)] min-h-96 animate-pulse motion-reduce:animate-none rounded-lg border border-line bg-surface">
      <span className="sr-only">{G.loading}</span>
    </div>
  ),
});

const SERVING_TONES: Record<ServingState, StatusTone> = {
  live: "success",
  pending: "stale",
  offline: "warning",
  stopped: "warning",
  not_published: "draft",
  retired: "draft",
};

const WORKING_LABELS: Record<NonNullable<GraphPiece["working"]>["status"], string> = {
  draft: UNIT_BADGES.draft,
  in_review: UNIT_BADGES.inReview,
  changes_requested: UNIT_BADGES.changesRequested,
  approved: UNIT_BADGES.approved,
  retired: UNIT_BADGES.retired,
};

// Narrow screens open on the list, which reads better than a small drawing.
// copy-lint-ignore: a media query, not copy.
const NARROW = "(max-width: 767px)";
function subscribeNarrow(listener: () => void) {
  const mq = window.matchMedia(NARROW);
  mq.addEventListener("change", listener);
  return () => mq.removeEventListener("change", listener);
}

type Props = {
  data: GraphData;
  /** Roles that may open the unit editor get "Open in editor"; others open the read only library page. */
  canEdit: boolean;
  canOpenDocuments: boolean;
  consumer: boolean;
};

const linkLabel = (type: LinkType, direction: "out" | "in") => (direction === "out" ? G.linkLabels[type] : G.linkIncoming[type]);

/** Spec for the Knowledge Graph screen: a read only map of pieces, their links and their documents. */
export function KnowledgeGraph({ data, canEdit, canOpenDocuments, consumer }: Props) {
  const ids = useId();
  const [filters, setFilters] = useState<GraphFilters>(() => DEFAULT_FILTERS(data));
  const [selected, setSelected] = useState<string | null>(null);
  const [listChoice, setListChoice] = useState<boolean | null>(null);
  const [query, setQuery] = useState("");
  const [focusRequest, setFocusRequest] = useState<{ id: string; n: number } | null>(null);
  const [resetToken, setResetToken] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const narrow = useSyncExternalStore(subscribeNarrow, () => window.matchMedia(NARROW).matches, () => false);
  const asList = listChoice ?? narrow;

  const view = useMemo(() => selectGraph(data, filters), [data, filters]);
  const titles = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of data.pieces) m.set(p.id, p.title);
    for (const d of data.documents) m.set(docNodeId(d.id), d.title);
    return m;
  }, [data]);
  const matches = useMemo(() => searchPieces(data.pieces, query), [data.pieces, query]);
  const statuses = consumer ? CONSUMER_STATUS_FILTERS : STATUS_FILTERS;
  const total = data.pieces.length;
  const nodeCount = view.pieces.length + view.documents.length;
  const drawn = useMemo(() => new Set([...view.pieces.map((p) => p.id), ...view.documents.map((d) => docNodeId(d.id))]), [view]);
  const selectedShown = selected && drawn.has(selected) ? selected : null;

  const update = (patch: Partial<GraphFilters>) => {
    setNotice(null);
    setFilters((f) => ({ ...f, ...patch }));
  };
  const toggleEdge = (t: EdgeType, on: boolean) =>
    setFilters((f) => {
      const next = new Set(f.edgeTypes);
      if (on) next.add(t);
      else next.delete(t);
      return { ...f, edgeTypes: next };
    });

  /**
   * Selects a node and centres it. If the view hides it, switches to a topic area (or Show all) that shows it,
   * never changing the status filter: when that filter hides it, a plain sentence says so instead.
   */
  const focusNode = (id: string) => {
    if (!isDocNode(id) && !drawn.has(id)) {
      const next = filtersToShow(data, filters, id);
      if (!next) {
        setNotice(G.hiddenByStatus(titles.get(id) ?? id, consumer));
        return;
      }
      setFilters(next);
    }
    setNotice(null);
    setSelected(id);
    setFocusRequest((r) => ({ id, n: (r?.n ?? 0) + 1 }));
  };

  const onSearch = (e: FormEvent) => {
    e.preventDefault();
    if (matches[0]) {
      focusNode(matches[0].id);
      setQuery("");
    }
  };

  const reset = () => {
    setSelected(null);
    setResetToken((n) => n + 1);
  };

  if (total === 0) {
    return (
      <section className="rounded-lg border border-line bg-surface p-4">
        <EmptyState text={G.emptyWorkspace} />
      </section>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <section aria-label={G.controlsLabel} className="flex flex-col gap-4 rounded-lg border border-line bg-surface p-4">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-[3fr_3fr_2fr_2fr]">
          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor={`${ids}-topic`} className="text-dense font-semibold text-ink">
              {G.topicLabel}
            </label>
            <select
              id={`${ids}-topic`}
              data-testid="graph-topic"
              value={filters.area ?? ""}
              onChange={(e) => update({ area: e.target.value || null })}
              className={selectClass}
            >
              {data.areas.map((a) => (
                <option key={a.key} value={a.key}>
                  {G.topicOption(a.label, a.count)}
                </option>
              ))}
              <option value="">{G.showAllOption(data.pieces.filter((p) => p.serving !== "retired").length)}</option>
            </select>
          </div>
          <form onSubmit={onSearch} role="search" className="relative flex min-w-0 flex-col gap-1.5">
            <label htmlFor={`${ids}-search`} className="text-dense font-semibold text-ink">
              {G.searchLabel}
            </label>
            <input
              id={`${ids}-search`}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") setQuery("");
              }}
              placeholder={G.searchPlaceholder}
              autoComplete="off"
              aria-describedby={`${ids}-search-status`}
              className={inputClass}
            />
            <p id={`${ids}-search-status`} role="status" className="sr-only">
              {query.trim() ? G.searchCount(matches.length) : ""}
            </p>
            {query.trim() ? (
              <div className="absolute top-full right-0 left-0 z-10 mt-1 rounded-md border border-line bg-surface p-1 shadow-sm">
                {matches.length === 0 ? (
                  <p className="px-2 py-1.5 text-dense text-ink-secondary">{G.searchNone}</p>
                ) : (
                  <ul aria-label={G.searchResultsLabel} className="flex flex-col">
                    {matches.map((p) => (
                      <li key={p.id}>
                        <button
                          type="button"
                          data-testid="graph-search-result"
                          onClick={() => {
                            focusNode(p.id);
                            setQuery("");
                          }}
                          className="flex w-full items-center justify-between gap-2 rounded-sm px-2 py-1.5 text-left text-dense text-ink hover:bg-hover focus-visible:outline-2 focus-visible:outline-brand-700"
                        >
                          <span className="truncate">{p.title}</span>
                          <span className="shrink-0 text-caption text-ink-secondary">{LANGUAGE_LABELS[p.language]}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : null}
          </form>
          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor={`${ids}-language`} className="text-dense font-semibold text-ink">
              {G.languageLabel}
            </label>
            <select
              id={`${ids}-language`}
              value={filters.language}
              onChange={(e) => update({ language: e.target.value as LanguageFilter })}
              className={selectClass}
            >
              {(["both", "en", "es"] as const).map((l) => (
                <option key={l} value={l}>
                  {G.languageOptions[l]}
                </option>
              ))}
            </select>
          </div>
          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor={`${ids}-status`} className="text-dense font-semibold text-ink">
              {G.statusLabel}
            </label>
            <select
              id={`${ids}-status`}
              value={filters.status}
              onChange={(e) => update({ status: e.target.value as StatusFilter })}
              className={selectClass}
            >
              {statuses.map((s) => (
                <option key={s} value={s}>
                  {G.statusOptions[s]}
                </option>
              ))}
            </select>
          </div>
        </div>

        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-dense font-semibold text-ink">{G.linkTypesLabel}</legend>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            {EDGE_TYPES.map((t) => (
              <label key={t} className="inline-flex items-center gap-2 text-dense text-ink">
                <input
                  type="checkbox"
                  checked={filters.edgeTypes.has(t)}
                  onChange={(e) => toggleEdge(t, e.target.checked)}
                  className="size-4 accent-brand-700"
                />
                <LineSwatch type={t} />
                {G.linkLabels[t]}
              </label>
            ))}
          </div>
        </fieldset>

        <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
          <label className="inline-flex items-center gap-2 text-dense text-ink">
            <input
              type="checkbox"
              checked={filters.showDocuments}
              onChange={(e) => update({ showDocuments: e.target.checked })}
              className="size-4 accent-brand-700"
            />
            {G.showDocuments}
          </label>
          <label className="inline-flex items-center gap-2 text-dense text-ink">
            <input
              type="checkbox"
              data-testid="graph-show-list"
              checked={asList}
              onChange={(e) => setListChoice(e.target.checked)}
              className="size-4 accent-brand-700"
            />
            {G.showList}
          </label>
          {asList ? null : (
            <Button type="button" variant="secondary" size="sm" onClick={reset} className="ml-auto">
              {G.resetView}
            </Button>
          )}
        </div>
      </section>

      <p role="status" className="text-dense text-ink-secondary" data-testid="graph-summary">
        {G.summary(view.pieces.length, view.links.length, view.documents.length)}
        {view.hidden > 0 ? ` ${G.capped(view.hidden)}` : ""}
        {notice ? (
          <span className="block font-semibold text-ink" data-testid="graph-notice">
            {notice}
          </span>
        ) : null}
      </p>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="flex min-w-0 flex-col gap-3">
          {nodeCount === 0 ? (
            <section className="rounded-lg border border-line bg-surface p-4" data-testid="graph-empty">
              <EmptyState
                text={G.empty}
                action={
                  <Button type="button" variant="secondary" onClick={() => setFilters(DEFAULT_FILTERS(data))}>
                    {G.resetView}
                  </Button>
                }
              />
            </section>
          ) : asList ? (
            <GraphList view={view} titles={titles} onSelect={setSelected} />
          ) : (
            <>
              <GraphCanvas
                view={view}
                label={G.canvasLabel(view.pieces.length + view.documents.length, view.links.length)}
                selectedId={selectedShown}
                onSelect={setSelected}
                focusRequest={focusRequest}
                resetToken={resetToken}
              />
              <p className="text-caption text-ink-secondary">{G.canvasHint}</p>
            </>
          )}
          {asList || nodeCount === 0 ? null : <Legend />}
        </div>
        <DetailPanel
          data={data}
          view={view}
          selected={selectedShown}
          titles={titles}
          canEdit={canEdit}
          canOpenDocuments={canOpenDocuments}
          onClose={() => setSelected(null)}
          onFocus={focusNode}
        />
      </div>
    </div>
  );
}

function LineSwatch({ type }: { type: LinkType }) {
  return (
    <svg width="28" height="10" aria-hidden="true" className="shrink-0">
      <line
        x1="1"
        y1="5"
        x2="27"
        y2="5"
        stroke={LINK_COLORS[type]}
        strokeWidth="2"
        strokeLinecap="round"
        strokeDasharray={type === "made_from" ? "1 4" : DASHED_EDGES.has(type as EdgeType) ? "6 4" : undefined}
      />
    </svg>
  );
}

function TypeSwatch({ type }: { type: GraphPiece["type"] | "document" }) {
  const color = type === "document" ? "var(--ink-muted)" : TYPE_COLORS[type];
  const fill = type === "document" ? "var(--canvas)" : color;
  return (
    <svg width="18" height="18" viewBox="-9 -9 18 18" aria-hidden="true" className="shrink-0">
      {type === "article" ? <circle r="6" fill={fill} stroke={color} strokeWidth="1.5" /> : null}
      {type === "task" ? <rect x="-5.5" y="-5.5" width="11" height="11" rx="2" fill={fill} stroke={color} strokeWidth="1.5" /> : null}
      {type === "script" ? <polygon points="0,-7 7,0 0,7 -7,0" fill={fill} stroke={color} strokeWidth="1.5" /> : null}
      {type === "document" ? <rect x="-8" y="-6" width="16" height="12" rx="2" fill={fill} stroke={color} strokeWidth="1.5" /> : null}
    </svg>
  );
}

function Legend() {
  return (
    <section aria-label={G.legendLabel} className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-4 text-dense text-ink">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <span className="font-semibold">{G.typesTitle}</span>
        {(["article", "task", "script"] as const).map((t) => (
          <span key={t} className="inline-flex items-center gap-2">
            <TypeSwatch type={t} />
            {G.types[t]}
          </span>
        ))}
        <span className="inline-flex items-center gap-2">
          <TypeSwatch type="document" />
          {G.document}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <span className="font-semibold">{G.statusTitle}</span>
        <span>{G.legendDimmed}</span>
        <span>{G.legendPending}</span>
        <span>{G.legendOutside}</span>
        <span className="inline-flex items-center gap-2">
          <LineSwatch type="made_from" />
          {G.linkLabels.made_from}
        </span>
      </div>
    </section>
  );
}

function ServingPill({ serving }: { serving: ServingState }) {
  return <StatusPill tone={SERVING_TONES[serving]} label={G.serving[serving]} />;
}

function groupLinks(nodeId: string, links: readonly GraphLink[]) {
  const groups = new Map<string, { label: string; others: string[] }>();
  for (const l of linksOf(nodeId, links)) {
    const label = linkLabel(l.type, l.direction);
    const g = groups.get(label) ?? { label, others: [] };
    g.others.push(l.other);
    groups.set(label, g);
  }
  return [...groups.values()];
}

const titleButton =
  "rounded-sm text-left text-body font-semibold text-brand-700 [overflow-wrap:anywhere] hover:text-brand-800 hover:underline focus-visible:outline-2 focus-visible:outline-brand-700";

/** The accessible alternative to the drawing: the same pieces, documents and links as plain lists. */
function GraphList({ view, titles, onSelect }: { view: ReturnType<typeof selectGraph>; titles: Map<string, string>; onSelect: (id: string) => void }) {
  const title = (id: string) => titles.get(id) ?? id;
  return (
    <div className="flex flex-col gap-4" data-testid="graph-list">
      <section aria-label={G.list.piecesLabel}>
        <h2 className="sr-only">{G.list.piecesLabel}</h2>
        <ul className="grid gap-3 xl:grid-cols-2">
          {view.pieces.map((p) => {
            const groups = groupLinks(p.id, view.links);
            return (
              <li key={p.id} data-testid="graph-list-row" data-id={p.id} className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-4">
                <div className="flex items-start gap-2">
                  <span className="mt-0.5">
                    <TypeSwatch type={p.type} />
                  </span>
                  <button type="button" onClick={() => onSelect(p.id)} aria-label={G.list.select(p.title)} className={titleButton}>
                    {p.title}
                  </button>
                </div>
                <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-dense text-ink-secondary">
                  <span>{TYPE_LABELS[p.type]}</span>
                  <span>{LANGUAGE_LABELS[p.language]}</span>
                  <ServingPill serving={p.serving} />
                  {p.outside ? <span>{G.outside}</span> : null}
                </p>
                <div className="text-dense">
                  <h3 className="font-semibold text-ink">{G.list.columns.links}</h3>
                  {groups.length === 0 ? (
                    <p className="text-ink-secondary">{G.list.noLinks}</p>
                  ) : (
                    <ul className="mt-1 flex flex-col gap-1 text-ink">
                      {groups.flatMap((g) =>
                        g.others.map((o) => (
                          <li key={`${g.label}:${o}`} data-testid="graph-list-link" className="[overflow-wrap:anywhere]">
                            {G.list.linkItem(g.label, title(o))}
                          </li>
                        )),
                      )}
                    </ul>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </section>
      {view.documents.length > 0 ? (
        <section aria-label={G.list.documentsLabel}>
          <h2 className="mb-2 text-lead font-semibold text-ink">{G.list.documentsLabel}</h2>
          <ul className="grid gap-3 xl:grid-cols-2">
            {view.documents.map((d) => {
              const id = docNodeId(d.id);
              const made = view.links.filter((l) => l.to === id).map((l) => l.from);
              return (
                <li key={d.id} data-testid="graph-list-document" className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-4">
                  <div className="flex items-start gap-2">
                    <span className="mt-0.5">
                      <TypeSwatch type="document" />
                    </span>
                    <button type="button" onClick={() => onSelect(id)} aria-label={G.list.select(d.title)} className={titleButton}>
                      {d.title}
                    </button>
                  </div>
                  <div className="text-dense">
                    <h3 className="font-semibold text-ink">{G.list.columns.pieces}</h3>
                    <ul className="mt-1 flex flex-col gap-1 text-ink">
                      {made.map((m) => (
                        <li key={m} className="[overflow-wrap:anywhere]">
                          {title(m)}
                        </li>
                      ))}
                    </ul>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

function DetailPanel({
  data,
  view,
  selected,
  titles,
  canEdit,
  canOpenDocuments,
  onClose,
  onFocus,
}: {
  data: GraphData;
  view: ReturnType<typeof selectGraph>;
  selected: string | null;
  titles: Map<string, string>;
  canEdit: boolean;
  canOpenDocuments: boolean;
  onClose: () => void;
  onFocus: (id: string) => void;
}) {
  const headingId = useId();
  const panelRef = useRef<HTMLElement>(null);
  // On a narrow screen the panel sits below the list, so bring it into view when something is selected.
  useEffect(() => {
    if (selected && window.matchMedia(NARROW).matches) panelRef.current?.scrollIntoView({ block: "start" });
  }, [selected]);
  const piece = selected && !isDocNode(selected) ? view.pieces.find((p) => p.id === selected) : undefined;
  const doc = selected && isDocNode(selected) ? data.documents.find((d) => docNodeId(d.id) === selected) : undefined;

  if (!piece && !doc) {
    return (
      <aside aria-label={G.panel.label} className="h-fit rounded-lg border border-line bg-surface p-4">
        <p className="text-body text-ink-secondary">{G.panel.hint}</p>
      </aside>
    );
  }
  const title = piece?.title ?? doc!.title;
  const groups = groupLinks(selected!, view.links);
  const id = encodeURIComponent(piece?.id ?? doc!.id);

  return (
    <aside ref={panelRef} aria-labelledby={headingId} data-testid="graph-panel" className="h-fit rounded-lg border border-line bg-surface lg:sticky lg:top-[calc(var(--header-height)+1rem)]">
      <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-3">
        <h2 id={headingId} className="text-lead font-semibold text-ink [overflow-wrap:anywhere]">
          {title}
        </h2>
        <button
          type="button"
          onClick={onClose}
          aria-label={G.panel.close}
          title={G.panel.close}
          className="-mr-1 flex size-8 shrink-0 items-center justify-center rounded-md text-ink-secondary hover:bg-canvas hover:text-ink focus-visible:outline-2 focus-visible:outline-brand-700"
        >
          <X {...ICON_INLINE} />
        </button>
      </div>
      <div className="flex flex-col gap-4 p-4">
        {piece ? (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-dense">
            <dt className="text-ink-secondary">{G.panel.type}</dt>
            <dd className="inline-flex items-center gap-2 text-ink">
              <TypeSwatch type={piece.type} />
              {TYPE_LABELS[piece.type]}
            </dd>
            <dt className="text-ink-secondary">{G.panel.language}</dt>
            <dd className="text-ink">{LANGUAGE_LABELS[piece.language]}</dd>
            <dt className="text-ink-secondary">{G.panel.status}</dt>
            <dd data-testid="graph-panel-status">
              <ServingPill serving={piece.serving} />
            </dd>
            <dt className="text-ink-secondary">{G.panel.publishedVersion}</dt>
            <dd className="text-ink">{piece.publishedVersion === null ? G.panel.notPublished : G.panel.version(piece.publishedVersion)}</dd>
            {piece.working && piece.working.status !== "retired" && piece.working.version !== piece.publishedVersion ? (
              <>
                <dt className="text-ink-secondary">{G.panel.workingStatus}</dt>
                <dd className="text-ink" data-testid="graph-panel-working">
                  {WORKING_LABELS[piece.working.status]}, {G.panel.version(piece.working.version)}
                </dd>
              </>
            ) : null}
          </dl>
        ) : doc?.removed ? (
          <p className="text-dense text-ink-secondary">{G.panel.removed}</p>
        ) : null}

        <section aria-labelledby={`${headingId}-links`} className="flex flex-col gap-2">
          <h3 id={`${headingId}-links`} className="text-dense font-semibold text-ink">
            {piece ? G.panel.links : G.panel.documentPieces}
          </h3>
          {groups.length === 0 ? (
            <p className="text-dense text-ink-secondary">{G.panel.noLinks}</p>
          ) : (
            groups.map((g) => (
              <div key={g.label} className="flex flex-col gap-1" data-testid="graph-panel-group">
                {piece ? <p className="text-caption font-semibold text-ink-secondary">{g.label}</p> : null}
                <ul className="flex flex-col gap-1">
                  {g.others.map((o) => (
                    <li key={o}>
                      <button
                        type="button"
                        data-testid="graph-panel-link"
                        onClick={() => onFocus(o)}
                        aria-label={G.panel.focus(titles.get(o) ?? o)}
                        className="rounded-sm text-left text-dense font-semibold text-brand-700 [overflow-wrap:anywhere] hover:text-brand-800 hover:underline focus-visible:outline-2 focus-visible:outline-brand-700"
                      >
                        {titles.get(o) ?? o}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))
          )}
        </section>

        <div className="flex flex-wrap gap-2">
          {piece ? (
            canEdit ? (
              <Link href={`/studio/units/${id}`} data-testid="graph-open-editor" className={cn(buttonVariants({ variant: "secondary" }))}>
                {G.panel.openEditor}
              </Link>
            ) : (
              <Link href={`/studio/library/${id}`} data-testid="graph-open" className={cn(buttonVariants({ variant: "secondary" }))}>
                {G.panel.open}
              </Link>
            )
          ) : canOpenDocuments && doc && !doc.removed ? (
            <Link href={`/studio/sources/${id}`} data-testid="graph-open-document" className={cn(buttonVariants({ variant: "secondary" }))}>
              {G.panel.openDocument}
            </Link>
          ) : null}
        </div>
      </div>
    </aside>
  );
}

