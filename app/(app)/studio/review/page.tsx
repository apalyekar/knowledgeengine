import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { PageHeader } from "@/components/shell/PageHeader";
import { Pagination } from "@/components/shell/Pagination";
import { LocalTime } from "@/components/studio/LocalTime";
import { EmptyState, PanelSkeleton } from "@/components/studio/Panel";
import { DataTable, Td, Th, cellLinkClass, rowClass } from "@/components/studio/table";
import { UnitBadge } from "@/components/studio/UnitBadge";
import { requirePageAccess } from "@/lib/auth/page";
import { STAGE_LABELS } from "@/lib/copy/governance";
import { NAV } from "@/lib/copy/shell";
import { CLASS_LABELS, REVIEW_SCREEN, TYPE_LABELS } from "@/lib/copy/studio";
import { listPageSize } from "@/lib/pageSize";
import { pageHref, pageParam, paginate } from "@/lib/paging";
import { personaLabel, reviewQueue, type QueueItem } from "@/lib/studio/data";
import { getCurrentWorkspace } from "@/lib/workspace/current";

export const metadata: Metadata = { title: REVIEW_SCREEN.title };

const APPROVALS = ["approvePeer", "approveLegal", "approveClinical"] as const;

function QueueTable({ items, label, testId }: { items: QueueItem[]; label: string; testId: string }) {
  return (
    <DataTable label={label}>
      <thead>
        <tr>
          <Th>{REVIEW_SCREEN.columns.title}</Th>
          <Th>{REVIEW_SCREEN.columns.type}</Th>
          <Th>{REVIEW_SCREEN.columns.class}</Th>
          <Th>{REVIEW_SCREEN.columns.stage}</Th>
          <Th>{REVIEW_SCREEN.columns.submittedBy}</Th>
          <Th>{REVIEW_SCREEN.columns.waiting}</Th>
        </tr>
      </thead>
      <tbody>
        {items.map((u) => (
          <tr key={u.id} className={rowClass} data-testid={testId}>
            <Td>
              <Link href={`/studio/review/${encodeURIComponent(u.id)}`} className={cellLinkClass}>
                {u.title}
              </Link>
            </Td>
            <Td>{TYPE_LABELS[u.type]}</Td>
            <Td className="text-ink-secondary">{CLASS_LABELS[u.regulatedClass]}</Td>
            <Td>
              {u.status === "in_review" ? <UnitBadge unit={u} stage={u.stage} /> : <span className="text-ink-secondary">{STAGE_LABELS[u.stage]}</span>}
            </Td>
            <Td className="text-ink-secondary">{personaLabel(u.requestedBy)}</Td>
            <Td className="text-ink-secondary">
              <LocalTime iso={u.updatedAt} />
            </Td>
          </tr>
        ))}
      </tbody>
    </DataTable>
  );
}

/** The ready to publish list pages on its own, so paging one list keeps the place in the other. */
const READY_PAGE = "readyPage";

async function Queue({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requirePageAccess(APPROVALS);
  const { wsId } = await getCurrentWorkspace();
  const params = await searchParams;
  const { waiting, publishable } = await reviewQueue(wsId, session.role);
  const size = await listPageSize();
  const waitingPage = paginate(waiting, pageParam(params.page), size);
  const readyPage = paginate(publishable, pageParam(params[READY_PAGE]), size);
  return (
    <>
      {waiting.length === 0 ? (
        <section className="rounded-lg border border-line bg-surface p-4">
          <EmptyState text={REVIEW_SCREEN.empty} />
        </section>
      ) : (
        <>
          <QueueTable items={waitingPage.items} label={REVIEW_SCREEN.title} testId="queue-row" />
          <Pagination paging={waitingPage} label={REVIEW_SCREEN.title} hrefFor={(p) => pageHref("/studio/review", params, p)} />
        </>
      )}
      {publishable.length ? (
        <section aria-labelledby="ready-title" className="flex flex-col gap-3">
          <h2 id="ready-title" className="scroll-mt-20 text-section font-semibold text-ink">
            {REVIEW_SCREEN.readyToPublish}
          </h2>
          <QueueTable items={readyPage.items} label={REVIEW_SCREEN.readyToPublish} testId="publish-row" />
          <Pagination
            paging={readyPage}
            label={REVIEW_SCREEN.readyToPublish}
            hrefFor={(p) => `${pageHref("/studio/review", params, p, READY_PAGE)}#ready-title`}
          />
        </section>
      ) : null}
    </>
  );
}

/** Spec 8.4 queue: what the signed in role may approve, oldest first, then approved units it may publish. */
export default function ReviewPage({ searchParams }: PageProps<"/studio/review">) {
  return (
    <>
      <PageHeader
        title={REVIEW_SCREEN.title}
        description={REVIEW_SCREEN.description}
        breadcrumb={[{ label: NAV.groups.studio }, { label: NAV.items.review }]}
      />
      <Suspense fallback={<PanelSkeleton />}>
        <Queue searchParams={searchParams} />
      </Suspense>
    </>
  );
}
