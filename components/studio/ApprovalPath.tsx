import { ChevronRight, Circle, CircleCheck, CircleDot, Undo2, type LucideIcon } from "lucide-react";
import { ICON_INLINE } from "@/components/shell/icons";
import { STAGE_LABELS } from "@/lib/copy/governance";
import { REVIEW_SCREEN } from "@/lib/copy/studio";
import type { Review } from "@/lib/domain/schemas";
import { stageStates, type Stage, type StageState } from "@/lib/studio/status";
import { cn } from "@/lib/utils";


const STATE_STYLE: Record<StageState, { icon: LucideIcon; className: string }> = {
  done: { icon: CircleCheck, className: "text-success" },
  current: { icon: CircleDot, className: "text-info" },
  upcoming: { icon: Circle, className: "text-ink-muted" },
  returned: { icon: Undo2, className: "text-warning" },
};

type ApprovalPathProps = {
  stages: Stage[];
  reviews: Partial<Record<Stage, Pick<Review, "decision" | "decidedBy">>>;
  /** Names for decidedBy ids. */
  names: Record<string, string>;
  inReview: boolean;
  published: boolean;
};

/**
 * Spec 7.8 required approval path with progress, for example "Peer review (done) then Legal approval
 * (current)", followed by publishing.
 */
export function ApprovalPath({ stages, reviews, names, inReview, published }: ApprovalPathProps) {
  const states = stageStates(stages, reviews, inReview);
  const items: { key: string; label: string; state: StageState; by: string | undefined }[] = stages.map((stage, i) => {
    const r = reviews[stage];
    const by = r?.decision === "approved" && r.decidedBy ? names[r.decidedBy] : undefined;
    return { key: stage, label: STAGE_LABELS[stage], state: states[i], by };
  });
  const allDone = items.every((i) => i.state === "done");
  items.push({
    key: "publish",
    label: REVIEW_SCREEN.publishStage,
    state: published ? "done" : allDone ? "current" : "upcoming",
    by: undefined,
  });

  return (
    <ol aria-label={REVIEW_SCREEN.pathLabel} data-testid="approval-path" className="flex flex-wrap items-center gap-x-2 gap-y-2">
      {items.map((item, i) => {
        const { icon: Icon, className } = STATE_STYLE[item.state];
        return (
          <li key={item.key} data-stage={item.key} data-state={item.state} className="flex items-center gap-2">
            {i > 0 ? <ChevronRight {...ICON_INLINE} className="text-ink-muted" /> : null}
            <span
              aria-current={item.state === "current" ? "step" : undefined}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-dense",
                item.state === "current" ? "border-line-strong bg-surface font-semibold text-ink" : "border-line bg-canvas text-ink-secondary",
              )}
            >
              <Icon {...ICON_INLINE} className={className} />
              <span>{item.label}</span>
              <span className="sr-only">: {REVIEW_SCREEN.stageState[item.state]}</span>
              {item.by ? <span className="text-caption text-ink-muted">({REVIEW_SCREEN.decidedBy(item.by)})</span> : null}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
