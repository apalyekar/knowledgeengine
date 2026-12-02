"use client";

import { ArrowDown, ArrowUp, CornerDownRight, Plus, Trash2 } from "lucide-react";
import { ICON_INLINE } from "@/components/shell/icons";
import { Button } from "@/components/ui/button";
import { EDITOR } from "@/lib/copy/studio";
import type { TaskBody } from "@/lib/domain/schemas";
import { cn } from "@/lib/utils";
import { inputClass, selectClass, textareaClass } from "../fields";

type Step = TaskBody["steps"][number];
type TaskEditorProps = {
  body: TaskBody;
  onChange: (body: TaskBody) => void;
  readOnly: boolean;
};

const KINDS = Object.keys(EDITOR.stepKinds) as Step["kind"][];

/** A step id not used yet: s1, s2, and so on. */
export function nextStepId(steps: readonly Pick<Step, "id">[]): string {
  const used = new Set(steps.map((s) => s.id));
  let n = steps.length + 1;
  while (used.has(`s${n}`)) n++;
  return `s${n}`;
}

const label = "text-dense font-semibold text-ink";

/** Spec 7.7 task editor: trigger, inputs, a step list with kinds, branches for decisions, and a flow preview. */
export function TaskEditor({ body, onChange, readOnly }: TaskEditorProps) {
  const setSteps = (steps: Step[]) => onChange({ ...body, steps });
  const updateStep = (i: number, patch: Partial<Step>) => setSteps(body.steps.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= body.steps.length) return;
    const next = [...body.steps];
    [next[i], next[j]] = [next[j], next[i]];
    setSteps(next);
  };
  const setKind = (i: number, kind: Step["kind"]) => {
    const s = body.steps[i];
    const patch: Partial<Step> = { kind };
    if (kind === "decision" && !s.branches?.length) patch.branches = [{ condition: "", next: "" }];
    updateStep(i, patch);
  };
  const stepOptions = body.steps.map((s) => s.id);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1.5">
        <label htmlFor="task-trigger" className="text-body font-semibold text-ink">
          {EDITOR.triggerLabel}
        </label>
        <textarea
          id="task-trigger"
          value={body.trigger}
          readOnly={readOnly}
          rows={2}
          aria-describedby="task-trigger-help"
          onChange={(e) => onChange({ ...body, trigger: e.target.value })}
          className={cn(textareaClass, "min-h-16")}
        />
        <p id="task-trigger-help" className="text-dense text-ink-muted">
          {EDITOR.triggerHelp}
        </p>
      </div>

      <fieldset className="flex flex-col gap-3">
        <legend className="mb-2 text-lead font-semibold text-ink">{EDITOR.inputsTitle}</legend>
        {body.inputs.map((input, i) => (
          <div key={i} className="grid items-end gap-2 sm:grid-cols-[1fr_2fr_auto]">
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`input-${i}-name`} className={label}>
                {EDITOR.inputName(i + 1)}
              </label>
              <input
                id={`input-${i}-name`}
                value={input.name}
                readOnly={readOnly}
                onChange={(e) => onChange({ ...body, inputs: body.inputs.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })}
                className={inputClass}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`input-${i}-description`} className={label}>
                {EDITOR.inputDescription(i + 1)}
              </label>
              <input
                id={`input-${i}-description`}
                value={input.description}
                readOnly={readOnly}
                onChange={(e) =>
                  onChange({ ...body, inputs: body.inputs.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)) })
                }
                className={inputClass}
              />
            </div>
            {!readOnly ? (
              <Button
                variant="ghost"
                size="icon"
                aria-label={EDITOR.removeInput(i + 1)}
                onClick={() => onChange({ ...body, inputs: body.inputs.filter((_, j) => j !== i) })}
              >
                <Trash2 {...ICON_INLINE} />
              </Button>
            ) : null}
          </div>
        ))}
        {!readOnly ? (
          <div>
            <Button variant="secondary" size="sm" onClick={() => onChange({ ...body, inputs: [...body.inputs, { name: "", description: "" }] })}>
              <Plus {...ICON_INLINE} />
              {EDITOR.addInput}
            </Button>
          </div>
        ) : null}
      </fieldset>

      <fieldset className="flex flex-col gap-3">
        <legend className="mb-2 text-lead font-semibold text-ink">{EDITOR.stepsTitle}</legend>
        {body.steps.map((step, i) => {
          const base = `step-${i}`;
          return (
            <div key={`${step.id}${i}`} className="flex flex-col gap-3 rounded-lg border border-line p-3" data-testid="task-step">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-dense font-medium text-ink-secondary">{EDITOR.stepLabel(step.id)}</span>
                {!readOnly ? (
                  <div className="flex items-center gap-1">
                    <Button variant="ghost" size="icon-sm" aria-label={EDITOR.moveUp(step.id)} disabled={i === 0} onClick={() => move(i, -1)}>
                      <ArrowUp {...ICON_INLINE} />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={EDITOR.moveDown(step.id)}
                      disabled={i === body.steps.length - 1}
                      onClick={() => move(i, 1)}
                    >
                      <ArrowDown {...ICON_INLINE} />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={EDITOR.removeStep(step.id)}
                      onClick={() => setSteps(body.steps.filter((_, j) => j !== i))}
                    >
                      <Trash2 {...ICON_INLINE} />
                    </Button>
                  </div>
                ) : null}
              </div>
              <div className="grid gap-3 sm:grid-cols-[180px_1fr]">
                <div className="flex flex-col gap-1.5">
                  <label htmlFor={`${base}-kind`} className={label}>
                    {EDITOR.stepKind(step.id)}
                  </label>
                  <select
                    id={`${base}-kind`}
                    value={step.kind}
                    disabled={readOnly}
                    onChange={(e) => setKind(i, e.target.value as Step["kind"])}
                    className={selectClass}
                  >
                    {KINDS.map((k) => (
                      <option key={k} value={k}>
                        {EDITOR.stepKinds[k]}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex flex-col gap-1.5">
                  <label htmlFor={`${base}-text`} className={label}>
                    {EDITOR.stepText(step.id)}
                  </label>
                  <textarea
                    id={`${base}-text`}
                    value={step.text}
                    readOnly={readOnly}
                    rows={2}
                    onChange={(e) => updateStep(i, { text: e.target.value })}
                    className={cn(textareaClass, "min-h-16")}
                  />
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <label htmlFor={`${base}-system`} className={label}>
                    {EDITOR.stepSystem(step.id)}
                  </label>
                  <input
                    id={`${base}-system`}
                    value={step.system ?? ""}
                    readOnly={readOnly}
                    placeholder={EDITOR.stepSystemPlaceholder}
                    onChange={(e) => updateStep(i, { system: e.target.value || undefined })}
                    className={inputClass}
                  />
                </div>
                {step.kind !== "decision" ? (
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor={`${base}-next`} className={label}>
                      {EDITOR.stepNext(step.id)}
                    </label>
                    <select
                      id={`${base}-next`}
                      value={step.next ?? ""}
                      disabled={readOnly}
                      onChange={(e) => updateStep(i, { next: e.target.value || undefined })}
                      className={selectClass}
                    >
                      <option value="">{EDITOR.nextNone}</option>
                      {stepOptions
                        .filter((id) => id !== step.id)
                        .map((id) => (
                          <option key={id} value={id}>
                            {EDITOR.stepLabel(id)}
                          </option>
                        ))}
                    </select>
                  </div>
                ) : null}
              </div>
              {step.kind === "decision" ? (
                <fieldset className="flex flex-col gap-2 rounded-md bg-canvas p-3">
                  <legend className="sr-only">{EDITOR.branchesTitle}</legend>
                  <p aria-hidden="true" className="text-dense font-semibold text-ink">
                    {EDITOR.branchesTitle}
                  </p>
                  {(step.branches ?? []).map((br, b) => (
                    <div key={b} className="grid items-end gap-2 sm:grid-cols-[2fr_1fr_auto]">
                      <div className="flex flex-col gap-1.5">
                        <label htmlFor={`${base}-branch-${b}-condition`} className={label}>
                          {EDITOR.branchCondition(step.id, b + 1)}
                        </label>
                        <input
                          id={`${base}-branch-${b}-condition`}
                          value={br.condition}
                          readOnly={readOnly}
                          onChange={(e) =>
                            updateStep(i, {
                              branches: (step.branches ?? []).map((x, k) => (k === b ? { ...x, condition: e.target.value } : x)),
                            })
                          }
                          className={inputClass}
                        />
                      </div>
                      <div className="flex flex-col gap-1.5">
                        <label htmlFor={`${base}-branch-${b}-next`} className={label}>
                          {EDITOR.branchNext(step.id, b + 1)}
                        </label>
                        <select
                          id={`${base}-branch-${b}-next`}
                          value={br.next}
                          disabled={readOnly}
                          onChange={(e) =>
                            updateStep(i, {
                              branches: (step.branches ?? []).map((x, k) => (k === b ? { ...x, next: e.target.value } : x)),
                            })
                          }
                          className={selectClass}
                        >
                          <option value="">{EDITOR.chooseStep}</option>
                          {stepOptions
                            .filter((id) => id !== step.id)
                            .map((id) => (
                              <option key={id} value={id}>
                                {EDITOR.stepLabel(id)}
                              </option>
                            ))}
                        </select>
                      </div>
                      {!readOnly ? (
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={EDITOR.removeBranch(step.id, b + 1)}
                          onClick={() => updateStep(i, { branches: (step.branches ?? []).filter((_, k) => k !== b) })}
                        >
                          <Trash2 {...ICON_INLINE} />
                        </Button>
                      ) : null}
                    </div>
                  ))}
                  {!readOnly ? (
                    <div>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => updateStep(i, { branches: [...(step.branches ?? []), { condition: "", next: "" }] })}
                      >
                        <Plus {...ICON_INLINE} />
                        {EDITOR.addBranch}
                      </Button>
                    </div>
                  ) : null}
                </fieldset>
              ) : null}
            </div>
          );
        })}
        {!readOnly ? (
          <div>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setSteps([...body.steps, { id: nextStepId(body.steps), kind: "instruction", text: "" }])}
            >
              <Plus {...ICON_INLINE} />
              {EDITOR.addStep}
            </Button>
          </div>
        ) : null}
      </fieldset>

      <FlowPreview steps={body.steps} />
    </div>
  );
}

/** Read only vertical stepper with branches, so the author sees the flow an advocate will follow. */
export function FlowPreview({ steps }: { steps: Step[] }) {
  return (
    <section aria-labelledby="flow-preview-title" className="flex flex-col gap-3">
      <h3 id="flow-preview-title" className="text-lead font-semibold text-ink">
        {EDITOR.flowTitle}
      </h3>
      {steps.length === 0 ? (
        <p className="text-body text-ink-secondary">{EDITOR.flowEmpty}</p>
      ) : (
        <ol className="flex flex-col" data-testid="flow-preview">
          {steps.map((s, i) => (
            <li key={`${s.id}${i}`} className="relative flex gap-3 pb-4 last:pb-0">
              {i < steps.length - 1 ? <span aria-hidden="true" className="absolute top-7 bottom-0 left-3.5 w-px bg-line-strong" /> : null}
              <span className="z-10 inline-flex size-7 shrink-0 items-center justify-center rounded-full border border-line-strong bg-surface font-mono text-caption text-ink-secondary">
                {i + 1}
              </span>
              <div className="flex min-w-0 flex-col gap-1 pt-1">
                <p className="text-body text-ink">
                  <span className="font-semibold">{EDITOR.stepKinds[s.kind]}.</span> {s.text}
                </p>
                {s.system ? <p className="text-caption text-ink-muted">{s.system}</p> : null}
                {s.kind === "decision" ? (
                  <ul className="flex flex-col gap-0.5">
                    {(s.branches ?? []).map((b, k) => (
                      <li key={k} className="flex items-center gap-1.5 text-dense text-ink-secondary">
                        <CornerDownRight {...ICON_INLINE} className="shrink-0" />
                        {EDITOR.flowIf(b.condition)}. {EDITOR.flowGoesTo(b.next ? EDITOR.stepLabel(b.next) : EDITOR.chooseStep)}
                      </li>
                    ))}
                  </ul>
                ) : s.next ? (
                  <p className="flex items-center gap-1.5 text-dense text-ink-secondary">
                    <CornerDownRight {...ICON_INLINE} className="shrink-0" />
                    {EDITOR.flowGoesTo(EDITOR.stepLabel(s.next))}
                  </p>
                ) : null}
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
