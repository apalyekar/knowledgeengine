import Link from "next/link";
import { CircleCheck, OctagonX, TriangleAlert, type LucideIcon } from "lucide-react";
import { ICON_INLINE } from "@/components/shell/icons";
import { SIDE_PANEL } from "@/lib/copy/studio";
import type { CheckResult } from "@/lib/domain/schemas";
import { orderChecks, type PresentedCheck } from "@/lib/studio/checks";
import { cn } from "@/lib/utils";
import { DiffView } from "./DiffView";
import { LocalTime } from "./LocalTime";

const STATUS: Record<CheckResult["status"], { icon: LucideIcon; className: string }> = {
  pass: { icon: CircleCheck, className: "text-success" },
  warn: { icon: TriangleAlert, className: "text-warning" },
  fail: { icon: OctagonX, className: "text-danger" },
};

type CheckListProps = {
  checks: PresentedCheck[];
  ranAt?: string | null;
  unitTitle?: string;
  /** Where the merge decision for a flagged duplicate is made. */
  reviewMergeHref?: string;
  /** Show the side by side text for a flagged duplicate. */
  showDuplicateDiff?: boolean;
};

/**
 * Readiness check results with status icon and word, the plain language detail, linked source titles and,
 * for a flagged duplicate, a side by side comparison. Raw evidence is never shown.
 */
export function CheckList({ checks, ranAt, unitTitle, reviewMergeHref, showDuplicateDiff = true }: CheckListProps) {
  if (checks.length === 0) return <p className="text-body text-ink-secondary">{SIDE_PANEL.checksEmpty}</p>;
  return (
    <div className="flex flex-col gap-2">
      {ranAt ? (
        <p className="text-caption text-ink-muted">
          {SIDE_PANEL.checksRan}: <LocalTime iso={ranAt} />
        </p>
      ) : null}
      <ul className="flex flex-col divide-y divide-line" data-testid="check-list">
        {orderChecks(checks).map((c) => {
          const { icon: Icon, className } = STATUS[c.status];
          return (
            <li key={c.check} data-check={c.check} data-status={c.status} className="flex flex-col gap-1 py-2">
              <div className="flex items-center gap-2">
                <Icon {...ICON_INLINE} className={cn("shrink-0", className)} />
                <span className="flex-1 text-body font-semibold text-ink">{c.label}</span>
                <span className={cn("text-caption font-semibold", className)}>{SIDE_PANEL.checkStatus[c.status]}</span>
              </div>
              <p className="ml-6 text-dense text-ink-secondary">{c.detail}</p>
              {c.sources?.length ? (
                <p className="ml-6 text-dense text-ink-secondary">
                  {SIDE_PANEL.linkedSources}: {c.sources.join(", ")}
                </p>
              ) : null}
              {c.duplicate ? (
                <div className="mt-1 ml-6 flex flex-col gap-2">
                  {showDuplicateDiff ? (
                    <DiffView
                      mode="split"
                      before={c.duplicate.diff.a}
                      after={c.duplicate.diff.b}
                      beforeLabel={unitTitle ? `${SIDE_PANEL.thisUnit}: ${unitTitle}` : SIDE_PANEL.thisUnit}
                      afterLabel={SIDE_PANEL.otherUnit(c.duplicate.otherTitle)}
                    />
                  ) : null}
                  {reviewMergeHref ? (
                    <Link
                      href={reviewMergeHref}
                      className="self-start rounded-sm text-dense font-semibold text-brand-700 hover:text-brand-800 hover:underline"
                    >
                      {SIDE_PANEL.reviewMerge}
                    </Link>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
