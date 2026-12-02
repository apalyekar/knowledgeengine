import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { PageHeader } from "@/components/shell/PageHeader";
import { Pagination } from "@/components/shell/Pagination";
import { inputClass, selectClass } from "@/components/studio/fields";
import { EmptyState, PanelSkeleton } from "@/components/studio/Panel";
import { DataTable, Td, Th, cellLinkClass, rowClass } from "@/components/studio/table";
import { OfflinePill, ReviewPill, ServingBadge, UnitBadge } from "@/components/studio/UnitBadge";
import { Button, buttonVariants } from "@/components/ui/button";
import { requirePageAccess } from "@/lib/auth/page";
import { NAV } from "@/lib/copy/shell";
import { KB_LABELS, LIBRARY_SCREEN, REVIEW_SCREEN, STUDIO_COMMON, TYPE_LABELS } from "@/lib/copy/studio";
import type { Kb } from "@/lib/domain/schemas";
import { listPageSize } from "@/lib/pageSize";
import { pageHref, pageParam, paginate } from "@/lib/paging";
import { listIntents, listUnits } from "@/lib/studio/data";
import { CONSUMER_STATUSES, LIBRARY_STATUSES, REVIEW_FILTERS, defaultStatus, filterLibrary, parseFilters, servedToConsumers, type LibraryFilters } from "@/lib/studio/library";
import { loadReviewContext, stoppedByReview, unitReviewView } from "@/lib/studio/reviewView";
import { formatBusinessDate } from "@/lib/settings/businessDate";
import { canOpenEditor } from "@/lib/studio/access";
import { mergedIds } from "@/lib/studio/status";
import { getCurrentWorkspace } from "@/lib/workspace/current";

export const metadata: Metadata = { title: LIBRARY_SCREEN.title };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function Select({
  name,
  label,
  value,
  options,
}: {
  name: keyof LibraryFilters;
  label: string;
  value: string;
  options: { value: string; label: string }[];
}) {
  const id = `library-${name}`;
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="text-dense font-semibold text-ink">
        {label}
      </label>
      <select id={id} name={name} defaultValue={value} className={selectClass}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}

async function Library({ searchParams }: { searchParams: SearchParams }) {
  const session = await requirePageAccess(["viewLibrary"]);
  const consumer = session.role === "advocate";
  const editor = canOpenEditor(session.role);
  const params = await searchParams;
  const filters = parseFilters(params, consumer);
  const { wsId } = await getCurrentWorkspace();
  const [units, intents] = await Promise.all([listUnits(wsId), listIntents(wsId)]);
  const merged = mergedIds(units);
  const reviewCtx = await loadReviewContext(wsId, units);
  const now = new Date();
  const reviews = new Map(units.map((u) => [u.id, unitReviewView(u, reviewCtx, now)]));
  // Consumers see served knowledge only: not retired, not taken offline, and not stopped by the review rules.
  const visible = consumer ? units.filter((u) => servedToConsumers(u, stoppedByReview(reviews.get(u.id)!))) : units;
  const results = filterLibrary(visible, filters, (u) => reviews.get(u.id)?.status ?? null).sort((a, b) => a.title.localeCompare(b.title));
  const paged = paginate(results, pageParam(params.page), await listPageSize());
  const domains = [...new Set(visible.map((u) => u.domain).filter(Boolean))].sort();
  const statuses = consumer ? CONSUMER_STATUSES : LIBRARY_STATUSES;
  const any = { value: "", label: LIBRARY_SCREEN.any };
  // Published views show what channels serve; working state views show the working copy's status.
  const servingView = CONSUMER_STATUSES.includes(filters.status);
  const filtered = Object.entries(filters).some(([k, v]) => (k === "status" ? v !== defaultStatus(consumer) : v !== ""));

  return (
    <>
      <form action="/studio/library" role="search" aria-label={LIBRARY_SCREEN.filtersLabel} className="flex flex-col gap-4 rounded-lg border border-line bg-surface p-4">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="library-q" className="text-dense font-semibold text-ink">
            {LIBRARY_SCREEN.searchLabel}
          </label>
          <input
            id="library-q"
            name="q"
            type="search"
            defaultValue={filters.q}
            placeholder={LIBRARY_SCREEN.searchPlaceholder}
            className={inputClass}
          />
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
          <Select
            name="kb"
            label={LIBRARY_SCREEN.kbLabel}
            value={filters.kb}
            options={[any, ...(Object.keys(KB_LABELS) as Kb[]).map((k) => ({ value: k, label: KB_LABELS[k] }))]}
          />
          <Select name="domain" label={LIBRARY_SCREEN.domainLabel} value={filters.domain} options={[any, ...domains.map((d) => ({ value: d, label: d }))]} />
          <Select
            name="intent"
            label={LIBRARY_SCREEN.intentLabel}
            value={filters.intent}
            options={[any, ...intents.map((i) => ({ value: i.id, label: i.label }))]}
          />
          <Select
            name="type"
            label={LIBRARY_SCREEN.typeLabel}
            value={filters.type}
            options={[any, ...(Object.keys(TYPE_LABELS) as (keyof typeof TYPE_LABELS)[]).map((t) => ({ value: t, label: TYPE_LABELS[t] }))]}
          />
          <Select
            name="status"
            label={LIBRARY_SCREEN.statusLabel}
            value={filters.status}
            options={statuses.map((s) => ({ value: s, label: LIBRARY_SCREEN.statusOptions[s] }))}
          />
          <Select
            name="review"
            label={LIBRARY_SCREEN.reviewLabel}
            value={filters.review}
            options={[any, ...REVIEW_FILTERS.map((r) => ({ value: r, label: LIBRARY_SCREEN.reviewOptions[r] }))]}
          />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" variant="primary">
            {LIBRARY_SCREEN.apply}
          </Button>
          {filtered ? (
            <Link href="/studio/library" className={buttonVariants({ variant: "ghost" })}>
              {LIBRARY_SCREEN.clear}
            </Link>
          ) : null}
        </div>
      </form>

      <p role="status" className="text-dense text-ink-secondary">
        {filters.q ? LIBRARY_SCREEN.resultsFor(results.length, filters.q) : LIBRARY_SCREEN.results(results.length)}
      </p>

      {results.length === 0 ? (
        <section className="rounded-lg border border-line bg-surface p-4">
          <EmptyState
            text={LIBRARY_SCREEN.empty}
            action={
              <Link href="/studio/library" className={buttonVariants({ variant: "secondary" })}>
                {LIBRARY_SCREEN.clear}
              </Link>
            }
          />
        </section>
      ) : (
        <DataTable label={LIBRARY_SCREEN.title}>
          <thead>
            <tr>
              <Th>{LIBRARY_SCREEN.columns.title}</Th>
              <Th>{LIBRARY_SCREEN.columns.type}</Th>
              <Th>{LIBRARY_SCREEN.columns.kb}</Th>
              <Th>{LIBRARY_SCREEN.columns.domain}</Th>
              <Th align="right">{LIBRARY_SCREEN.columns.version}</Th>
              <Th>{LIBRARY_SCREEN.columns.status}</Th>
              <Th>{LIBRARY_SCREEN.columns.review}</Th>
              {editor ? <Th>{LIBRARY_SCREEN.columns.actions}</Th> : null}
            </tr>
          </thead>
          <tbody>
            {paged.items.map((u) => (
              <tr key={u.id} className={rowClass} data-testid="library-row">
                <Td>
                  <Link href={`/studio/library/${encodeURIComponent(u.id)}`} className={cellLinkClass}>
                    {u.published?.title ?? u.title}
                  </Link>
                </Td>
                <Td>{TYPE_LABELS[u.type]}</Td>
                <Td className="text-ink-secondary">{KB_LABELS[u.kb]}</Td>
                <Td className="text-ink-secondary">{u.domain}</Td>
                <Td align="right">{STUDIO_COMMON.version(u.published?.version ?? u.version)}</Td>
                <Td>
                  <span className="inline-flex flex-wrap gap-1">
                    {servingView ? <ServingBadge unit={u} merged={merged.has(u.id)} /> : <UnitBadge unit={u} merged={merged.has(u.id)} />}
                    {u.status === "approved" && (servingView || u.published?.version === u.version) ? null : <OfflinePill unit={u} />}
                  </span>
                </Td>
                <Td>
                  {u.status === "retired" ? null : (
                    <span className="inline-flex flex-wrap items-center gap-1" data-testid="library-review">
                      <span className="text-dense text-ink-secondary">
                        <time dateTime={reviews.get(u.id)!.reviewBy}>{formatBusinessDate(reviews.get(u.id)!.reviewBy)}</time>
                      </span>
                      <ReviewPill status={reviews.get(u.id)!.status} />
                    </span>
                  )}
                </Td>
                {editor ? (
                  <Td>
                    <Link href={`/studio/units/${encodeURIComponent(u.id)}`} className={cellLinkClass} data-testid="open-in-editor">
                      {REVIEW_SCREEN.openEditor}
                      <span className="sr-only">: {u.published?.title ?? u.title}</span>
                    </Link>
                  </Td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </DataTable>
      )}
      <Pagination paging={paged} label={LIBRARY_SCREEN.title} hrefFor={(p) => pageHref("/studio/library", params, p)} />
    </>
  );
}

/**
 * Spec 7.9 library, and the single list of knowledge (owner decision 2026-11-30): advocates see published units;
 * other roles see every state by default and can filter by status. Editors and approvers open units from here.
 */
export default function LibraryPage({ searchParams }: PageProps<"/studio/library">) {
  return (
    <>
      <PageHeader
        title={LIBRARY_SCREEN.title}
        description={LIBRARY_SCREEN.description}
        breadcrumb={[{ label: NAV.groups.studio }, { label: NAV.items.library }]}
      />
      <Suspense fallback={<PanelSkeleton rows={2} />}>
        <Library searchParams={searchParams} />
      </Suspense>
    </>
  );
}
