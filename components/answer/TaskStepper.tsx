"use client";

import { useState } from "react";
import { CircleCheck, CornerDownRight, TriangleAlert } from "lucide-react";
import { ICON_INLINE } from "@/components/shell/icons";
import { Panel } from "@/components/studio/Panel";
import { Button } from "@/components/ui/button";
import type { RenderedTask } from "@/lib/answer/render";
import { ADVOCATE_COPY, TASK_PANEL } from "@/lib/copy/channels";
import { cn } from "@/lib/utils";

type Step = RenderedTask["steps"][number];
type Visit = { stepId: string; choice?: string };

/** A path longer than this means the task loops; the stepper stops offering further steps. */
const MAX_PATH = 60;

/** The step after `step`, given the branch chosen at a decision. Null at the end of the task. */
function nextOf(step: Step, choice?: string): string | null {
  if (step.kind === "decision") return step.branches?.find((b) => b.condition === choice)?.next ?? null;
  return step.next ?? null;
}

/** A step ends the task when nothing follows it: no next step, or a decision with no branches. */
const endsTask = (step: Step) => (step.kind === "decision" ? !step.branches?.length : !step.next);

function StepBody({ step }: { step: Step }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <p className="text-body text-ink">{step.text}</p>
      {step.system ? <p className="text-dense text-ink-secondary">{TASK_PANEL.system(step.system)}</p> : null}
    </div>
  );
}

function KindLabel({ step }: { step: Step }) {
  const escalate = step.kind === "escalate";
  return (
    <span
      className={cn(
        "inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2 text-caption font-semibold",
        escalate ? "bg-warning-tint text-warning" : "bg-canvas text-ink-secondary",
      )}
    >
      {escalate ? <TriangleAlert {...ICON_INLINE} /> : null}
      {TASK_PANEL.kinds[step.kind]}
    </span>
  );
}

/**
 * Spec 8.7 guided task panel: an interactive stepper. The advocate moves step by step, chooses a branch at each
 * decision, and the escalation step is highlighted with a tint, an icon and the word Escalate.
 */
export function TaskStepper({ task, className }: { task: RenderedTask; className?: string }) {
  const steps = task.steps;
  const byId = new Map(steps.map((s) => [s.id, s]));
  const [path, setPath] = useState<Visit[]>(() => (steps[0] ? [{ stepId: steps[0].id }] : []));

  const current = path.at(-1);
  const currentStep = current ? byId.get(current.stepId) : undefined;
  const finished = !currentStep || endsTask(currentStep) || path.length >= MAX_PATH;

  const advance = (choice?: string) => {
    if (!currentStep) return;
    const next = nextOf(currentStep, choice);
    const visited = path.slice(0, -1).concat({ stepId: currentStep.id, ...(choice ? { choice } : {}) });
    setPath(next && byId.has(next) ? visited.concat({ stepId: next }) : visited);
  };

  return (
    <Panel
      title={TASK_PANEL.title}
      id="task-panel"
      className={className}
      aside={
        path.length > 1 ? (
          <Button variant="ghost" size="sm" onClick={() => setPath(steps[0] ? [{ stepId: steps[0].id }] : [])}>
            {TASK_PANEL.startOver}
          </Button>
        ) : null
      }
    >
      <div className="flex flex-col gap-4" data-testid="task-stepper" data-unit={task.unitId}>
        <div className="flex flex-col gap-1">
          <p className="text-body font-semibold text-ink">{task.title}</p>
          <p className="text-dense text-ink-secondary">
            {ADVOCATE_COPY.versionLong(task.version)}. {task.trigger}
          </p>
        </div>
        {task.inputs.length > 0 ? (
          <div className="flex flex-col gap-1">
            <h3 className="text-caption font-semibold text-ink-secondary">{TASK_PANEL.gather}</h3>
            <ul className="flex flex-col gap-1">
              {task.inputs.map((input) => (
                <li key={input.name} className="text-dense text-ink">
                  <span className="font-semibold">{input.name}</span>
                  <span className="text-ink-secondary">: {input.description}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <ol className="flex flex-col gap-2" aria-label={TASK_PANEL.title}>
          {path.map((visit, i) => {
            const step = byId.get(visit.stepId);
            if (!step) return null;
            const active = i === path.length - 1;
            const escalate = step.kind === "escalate";
            return (
              <li
                key={`${visit.stepId}-${i}`}
                data-step-id={step.id}
                data-kind={step.kind}
                data-current={active}
                aria-current={active ? "step" : undefined}
                className={cn(
                  "flex flex-col gap-2 rounded-md px-3 py-2",
                  escalate ? "bg-warning-tint" : active ? "bg-brand-50" : "bg-surface",
                  !escalate && !active && "border border-line",
                )}
                data-escalate={escalate}
              >
                <div className="flex flex-wrap items-center gap-2">
                  {active ? null : <CircleCheck {...ICON_INLINE} className="shrink-0 text-success" />}
                  <span className="text-caption font-semibold text-ink-secondary">{TASK_PANEL.step(i + 1)}</span>
                  <KindLabel step={step} />
                  {active && !finished ? <span className="sr-only">{TASK_PANEL.current}</span> : null}
                </div>
                <StepBody step={step} />
                {escalate ? <p className="text-dense font-semibold text-warning">{TASK_PANEL.escalateNote}</p> : null}
                {visit.choice ? (
                  <p className="flex items-center gap-1 text-dense text-ink-secondary">
                    <CornerDownRight {...ICON_INLINE} className="shrink-0" />
                    {TASK_PANEL.chose(visit.choice)}
                  </p>
                ) : null}
                {active && !finished && step.kind === "decision" ? (
                  <fieldset className="flex flex-col gap-2">
                    <legend className="mb-1 text-caption font-semibold text-ink-secondary">{TASK_PANEL.chooseBranch}</legend>
                    <div className="flex flex-wrap gap-2">
                      {(step.branches ?? []).map((b) => (
                        <Button key={b.condition} variant="secondary" size="sm" className="h-auto min-h-8 py-1 whitespace-normal text-left" onClick={() => advance(b.condition)}>
                          {b.condition}
                        </Button>
                      ))}
                    </div>
                  </fieldset>
                ) : null}
                {active && step.kind !== "decision" && !finished ? (
                  <div>
                    <Button variant="secondary" size="sm" onClick={() => advance()}>
                      {TASK_PANEL.next}
                    </Button>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ol>
        {finished ? (
          <p role="status" className="flex items-center gap-2 text-body text-ink-secondary" data-testid="task-done">
            <CircleCheck {...ICON_INLINE} className="shrink-0 text-success" />
            {TASK_PANEL.done}. {TASK_PANEL.doneText}
          </p>
        ) : null}
      </div>
    </Panel>
  );
}
