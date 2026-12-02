import Link from "next/link";
import type { ReactNode } from "react";
import { Circle, CircleCheck, LoaderCircle, OctagonX, TriangleAlert, type LucideIcon } from "lucide-react";
import { ICON_INLINE } from "@/components/shell/icons";
import { CHECK_LABELS } from "@/lib/copy/checks";
import { STEP_LABELS } from "@/lib/copy/ingest";
import { INGEST_SCREEN, SIDE_PANEL, STUDIO_COMMON } from "@/lib/copy/studio";
import type { IngestJob } from "@/lib/domain/schemas";
import { CHECK_ORDER, type CheckKey } from "@/lib/studio/checks";
import { cn } from "@/lib/utils";

export type StepStatus = IngestJob["status"];
export type CheckCounts = Record<CheckKey, { pass: number; warn: number; fail: number }>;

const ICONS: Record<StepStatus, { icon: LucideIcon; className: string }> = {
  pending: { icon: Circle, className: "text-ink-muted" },
  running: { icon: LoaderCircle, className: "animate-spin text-info motion-reduce:animate-none" },
  passed: { icon: CircleCheck, className: "text-success" },
  warning: { icon: TriangleAlert, className: "text-warning" },
  stopped: { icon: OctagonX, className: "text-danger" },
};

/** Screen reader words for a check sub step: a failing check is not a stopped step. */
const CHECK_SR: Record<StepStatus, string> = {
  pending: INGEST_SCREEN.stepStatus.pending,
  running: INGEST_SCREEN.stepStatus.running,
  passed: SIDE_PANEL.checkStatus.pass,
  warning: SIDE_PANEL.checkStatus.warn,
  stopped: SIDE_PANEL.checkStatus.fail,
};

/** Steps whose details live on the source screen. */
const VIEWABLE = new Set(["security_screen", "phi_scrub", "diagnosis", "sections", "units_extracted", "readiness_checks", "result"]);

export function StepIcon({ status, srLabel }: { status: StepStatus; srLabel?: string }) {
  const { icon: Icon, className } = ICONS[status];
  return (
    <>
      <Icon {...ICON_INLINE} className={cn("shrink-0", className)} />
      <span className="sr-only">{srLabel ?? INGEST_SCREEN.stepStatus[status]}: </span>
    </>
  );
}

function checkStatus(counts: CheckCounts[CheckKey] | undefined, parent: StepStatus): StepStatus {
  if (!counts || parent === "pending" || parent === "running") return parent;
  if (counts.fail > 0) return "stopped";
  if (counts.warn > 0) return "warning";
  return counts.pass > 0 ? "passed" : parent;
}

type StepListProps = {
  steps: IngestJob["steps"];
  /** Per check counts once checks have run, for the seven sub steps. */
  readiness?: CheckCounts | null;
  /** Link to the source detail, once the source exists. */
  sourceHref?: string;
  /** What to do next, shown under a stopped step. */
  nextAction?: ReactNode;
};

/**
 * Spec 7.4a and 8.1a step list. A passed step stays on one line; a warning or a stop expands with the
 * reason and what to do next. Readiness checks list the seven checks as sub steps.
 */
export function StepList({ steps, readiness, sourceHref, nextAction }: StepListProps) {
  return (
    <ol className="flex flex-col">
      {steps.map((step) => {
        const expanded = step.status === "warning" || step.status === "stopped";
        const showView = Boolean(sourceHref) && VIEWABLE.has(step.name) && step.status !== "pending" && step.status !== "running";
        return (
          <li key={step.name} data-step={step.name} data-status={step.status} className="py-1.5">
            <div className="flex min-h-6 items-center gap-2">
              <StepIcon status={step.status} />
              <span className={cn("w-40 shrink-0 text-body", step.status === "pending" ? "text-ink-secondary" : "text-ink")}>
                {STEP_LABELS[step.name]}
              </span>
              {!expanded && step.detail ? (
                <span className="min-w-0 flex-1 truncate text-dense text-ink-secondary" title={step.detail}>
                  {step.detail}
                </span>
              ) : (
                <span className="flex-1" />
              )}
              {showView && sourceHref ? (
                <Link
                  href={sourceHref}
                  className="shrink-0 rounded-sm text-dense font-semibold text-brand-700 hover:text-brand-800 hover:underline"
                >
                  {STUDIO_COMMON.view}
                  <span className="sr-only"> {STEP_LABELS[step.name]}</span>
                </Link>
              ) : null}
            </div>
            {expanded && step.detail ? (
              <div
                className={cn(
                  "mt-1 ml-6 rounded-md px-3 py-2 text-dense",
                  step.status === "stopped" ? "bg-danger-tint text-danger" : "bg-warning-tint text-warning",
                )}
              >
                <p>{step.detail}</p>
                {step.status === "stopped" && step.name !== "result" && nextAction ? (
                  <div className="mt-1 text-ink">{nextAction}</div>
                ) : null}
              </div>
            ) : null}
            {step.name === "readiness_checks" ? (
              <ul aria-label={INGEST_SCREEN.checksLabel} className="mt-1 ml-6 flex flex-wrap gap-x-4 gap-y-1">
                {CHECK_ORDER.map((check) => {
                  const status = checkStatus(readiness?.[check], step.status);
                  return (
                    <li key={check} data-check={check} data-status={status} className="flex items-center gap-1.5 text-dense text-ink-secondary">
                      <StepIcon status={status} srLabel={CHECK_SR[status]} />
                      {CHECK_LABELS[check]}
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}
