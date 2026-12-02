import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { PageHeader } from "@/components/shell/PageHeader";
import { Pagination } from "@/components/shell/Pagination";
import { DraftGapButton } from "@/components/studio/DraftGapButton";
import { selectClass } from "@/components/studio/fields";
import { GapDraftStatus } from "@/components/studio/GapDraftStatus";
import { LocalTime } from "@/components/studio/LocalTime";
import { ShowcaseNote } from "@/components/studio/Notice";
import { EmptyState, PanelSkeleton } from "@/components/studio/Panel";
import { DataTable, Td, Th, cellLinkClass, rowClass } from "@/components/studio/table";
import { Button, buttonVariants } from "@/components/ui/button";
import { requirePageAccess } from "@/lib/auth/page";
import { can } from "@/lib/auth/permissions";
import { GAPS_SCREEN } from "@/lib/copy/gaps";
import { NAV } from "@/lib/copy/shell";
import { KB_LABELS, LANGUAGE_LABELS } from "@/lib/copy/studio";
import { Kb } from "@/lib/domain/schemas";
import { loadGapPage } from "@/lib/gaps/gaps";
import { listPageSize } from "@/lib/pageSize";
import { pageHref, pageParam } from "@/lib/paging";
import { canOpenEditor } from "@/lib/studio/access";
import { getCurrentWorkspace } from "@/lib/workspace/current";

export const metadata: Metadata = { title: GAPS_SCREEN.title };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

async function Gaps({ searchParams }: { searchParams: SearchParams }) {
  const session = await requirePageAccess(["viewGaps"]);
  const { wsId, showcase } = await getCurrentWorkspace();
  const params = await searchParams;
  const rawKb = params.kb;
  const parsedKb = Kb.safeParse(Array.isArray(rawKb) ? rawKb[0] : rawKb);
  const kb = parsedKb.success ? parsedKb.data : undefined;
  const result = await loadGapPage(wsId, { kb }, pageParam(params.page), await listPageSize());
  const gaps = result.items;
  const mayDraft = can(session.role, "draftGap");
  const editor = canOpenEditor(session.role);

  return (
    <>
      {showcase ? <ShowcaseNote /> : null}

      <form
        action="/studio/gaps"
        role="search"
        aria-label={GAPS_SCREEN.filtersLabel}
        className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4 sm:flex-row sm:items-end"
      >
        <div className="flex min-w-0 flex-col gap-1.5 sm:w-72">
          <label htmlFor="gaps-kb" className="text-dense font-semibold text-ink">
            {GAPS_SCREEN.kbLabel}
          </label>
          <select id="gaps-kb" name="kb" defaultValue={kb ?? ""} className={selectClass}>
            <option value="">{GAPS_SCREEN.anyKb}</option>
            {(Object.keys(KB_LABELS) as Kb[]).map((k) => (
              <option key={k} value={k}>
                {KB_LABELS[k]}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" variant="secondary">
            {GAPS_SCREEN.apply}
          </Button>
          {kb ? (
            <Link href="/studio/gaps" className={buttonVariants({ variant: "ghost" })}>
              {GAPS_SCREEN.clear}
            </Link>
          ) : null}
        </div>
      </form>

      <p role="status" className="text-dense text-ink-secondary">
        {GAPS_SCREEN.results(result.total)}
      </p>

      {result.total === 0 ? (
        <section className="rounded-lg border border-line bg-surface p-4">
          <EmptyState
            text={kb ? GAPS_SCREEN.emptyFiltered : GAPS_SCREEN.empty}
            action={
              kb ? (
                <Link href="/studio/gaps" className={buttonVariants({ variant: "secondary" })}>
                  {GAPS_SCREEN.clear}
                </Link>
              ) : undefined
            }
          />
        </section>
      ) : (
        <DataTable label={GAPS_SCREEN.title}>
          <thead>
            <tr>
              <Th>{GAPS_SCREEN.columns.question}</Th>
              <Th>{GAPS_SCREEN.columns.kb}</Th>
              <Th>{GAPS_SCREEN.columns.language}</Th>
              <Th align="right">{GAPS_SCREEN.columns.count}</Th>
              <Th>{GAPS_SCREEN.columns.firstSeen}</Th>
              <Th>{GAPS_SCREEN.columns.lastSeen}</Th>
              <Th>{GAPS_SCREEN.columns.draft}</Th>
            </tr>
          </thead>
          <tbody>
            {gaps.map((g) => (
              <tr key={g.id} className={rowClass} data-testid="gap-row" data-gap={g.id}>
                <Td className="min-w-64 max-w-md">
                  <Link href={`/studio/gaps/${encodeURIComponent(g.id)}`} className={cellLinkClass}>
                    {g.questionScrubbed}
                  </Link>
                </Td>
                <Td className="whitespace-nowrap text-ink-secondary">{KB_LABELS[g.kb]}</Td>
                <Td className="text-ink-secondary">{LANGUAGE_LABELS[g.language ?? "en"]}</Td>
                <Td align="right">
                  <span data-testid="gap-count">{g.count}</span>
                </Td>
                <Td className="whitespace-nowrap text-ink-secondary">
                  <LocalTime iso={g.firstSeen} />
                </Td>
                <Td className="whitespace-nowrap text-ink-secondary">
                  <LocalTime iso={g.lastSeen} />
                </Td>
                <Td className="min-w-48">
                  {mayDraft ? (
                    <DraftGapButton
                      gapId={g.id}
                      question={g.questionScrubbed}
                      editor={editor}
                      disabled={showcase}
                      draft={g.draft && !g.draftClosed ? <GapDraftStatus gap={g} role={session.role} /> : undefined}
                      previous={g.draftClosed ? <GapDraftStatus gap={g} role={session.role} label={GAPS_SCREEN.lastDraft} /> : undefined}
                    />
                  ) : g.draft ? (
                    <GapDraftStatus gap={g} role={session.role} />
                  ) : (
                    <span className="text-ink-secondary">{GAPS_SCREEN.noDraft}</span>
                  )}
                </Td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      )}
      <Pagination paging={result} label={GAPS_SCREEN.title} hrefFor={(p) => pageHref("/studio/gaps", params, p)} />
    </>
  );
}

/** Spec 7.17a: declined general and regulated questions, grouped by similar wording, with "Draft an answer". */
export default function GapsPage({ searchParams }: PageProps<"/studio/gaps">) {
  return (
    <>
      <PageHeader
        title={GAPS_SCREEN.title}
        description={GAPS_SCREEN.description}
        breadcrumb={[{ label: NAV.groups.studio }, { label: NAV.items.gaps }]}
      />
      <Suspense fallback={<PanelSkeleton rows={2} />}>
        <Gaps searchParams={searchParams} />
      </Suspense>
    </>
  );
}
