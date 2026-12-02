import type { ReactNode } from "react";
import { CircleCheck, CircleMinus, OctagonX, TriangleAlert, type LucideIcon } from "lucide-react";
import { ICON_INLINE } from "@/components/shell/icons";
import { LocalTime } from "@/components/studio/LocalTime";
import { Panel } from "@/components/studio/Panel";
import { decidingStepIndex, modelLabel, namesInternals, sortSteps, summaryDetail } from "@/lib/answer/channelView";
import { TRACE_VIEW } from "@/lib/copy/channels";
import { RISK_CATEGORY_LABELS } from "@/lib/copy/risk";
import type { Trace, TraceStep } from "@/lib/domain/schemas";
import { cn } from "@/lib/utils";

const STATUS: Record<TraceStep["status"], { icon: LucideIcon; className: string }> = {
  ok: { icon: CircleCheck, className: "text-success" },
  blocked: { icon: OctagonX, className: "text-danger" },
  abstain: { icon: CircleMinus, className: "text-warning" },
  error: { icon: TriangleAlert, className: "text-danger" },
};

const stepLabel = (name: string) => TRACE_VIEW.stepLabels[name] ?? name;
const formatScore = (n: number) => (Number.isInteger(n) ? n.toLocaleString("en-US") : n.toFixed(2));

function Fact({ label, children, mono = false }: { label: string; children: ReactNode; mono?: boolean }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-caption font-semibold text-ink-secondary">{label}</dt>
      <dd className={cn("text-body text-ink", mono && "font-mono text-dense break-all")}>{children}</dd>
    </div>
  );
}

type TraceTimelineProps = {
  trace: Trace;
  /** Advocates see the summary; the Admin sees the full trace with the question, units, tokens and cost. */
  mode: "summary" | "full";
};

/**
 * Spec 7.16 and 8.9 Why this answer: a vertical timeline of each step in start order, with a status icon and
 * word, duration, scores and the step that decided the outcome, plus the prompt and policy versions and the
 * model id. Every string from the trace is rendered as text, never as HTML.
 */
export function TraceTimeline({ trace, mode }: TraceTimelineProps) {
  const full = mode === "full";
  const decidingIndex = decidingStepIndex(trace);
  const deciding = decidingIndex >= 0 ? trace.steps[decidingIndex] : undefined;
  const steps = sortSteps(trace.steps);
  const versions = Object.entries(trace.versions ?? {});
  const risk = trace.risk;
  const riskCategory = risk?.category ? (RISK_CATEGORY_LABELS[risk.category] ?? risk.category) : undefined;

  return (
    <div className="flex flex-col gap-6" data-testid="trace" data-trace={trace.traceId}>
      <Panel title={TRACE_VIEW.outcome}>
        <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Fact label={TRACE_VIEW.outcome}>
            <span data-testid="trace-outcome">{TRACE_VIEW.outcomes[trace.decision]}</span>
          </Fact>
          {trace.reason ? <Fact label={TRACE_VIEW.reason}>{TRACE_VIEW.reasons[trace.reason] ?? trace.reason}</Fact> : null}
          {risk && (full || riskCategory) ? (
            <Fact label={TRACE_VIEW.risk}>{full ? TRACE_VIEW.riskLabel(risk.tier, riskCategory) : riskCategory}</Fact>
          ) : null}
          {deciding ? (
            <Fact label={TRACE_VIEW.decidingStep}>
              <span data-testid="trace-deciding">{stepLabel(deciding.name)}</span>
            </Fact>
          ) : null}
          {trace.totalMs !== undefined ? <Fact label={TRACE_VIEW.totalTime}>{TRACE_VIEW.ms(trace.totalMs)}</Fact> : null}
          <Fact label={TRACE_VIEW.model} mono={full && !!trace.model}>
            <span data-testid="trace-model">{trace.model ? (full ? trace.model : modelLabel(trace.model)) : TRACE_VIEW.noModel}</span>
          </Fact>
          {full ? (
            <>
              <Fact label={TRACE_VIEW.channel}>{trace.channel}</Fact>
              {trace.createdAt ? (
                <Fact label={TRACE_VIEW.createdAt}>
                  <LocalTime iso={trace.createdAt} />
                </Fact>
              ) : null}
              <Fact label={TRACE_VIEW.tokens}>
                <span className="tabular-nums">
                  {(trace.tokensIn ?? 0).toLocaleString("en-US")} / {(trace.tokensOut ?? 0).toLocaleString("en-US")}
                </span>
              </Fact>
              <Fact label={TRACE_VIEW.cost}>
                <span className="tabular-nums">${trace.estCostUsd.toFixed(4)}</span>
              </Fact>
            </>
          ) : null}
        </dl>
        {full ? (
          <dl className="mt-4 grid gap-4 border-t border-line pt-4">
            <Fact label={TRACE_VIEW.question}>
              <span data-testid="trace-question">{trace.question}</span>
            </Fact>
            {trace.units?.length ? (
              <Fact label={TRACE_VIEW.units} mono>
                {trace.units.join(", ")}
              </Fact>
            ) : null}
          </dl>
        ) : null}
      </Panel>

      <Panel title={TRACE_VIEW.versions}>
        {versions.length ? (
          <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3" data-testid="trace-versions">
            {versions.map(([key, value]) => (
              <Fact key={key} label={TRACE_VIEW.versionLabels[key] ?? key} mono>
                {value}
              </Fact>
            ))}
          </dl>
        ) : (
          <p className="text-body text-ink-secondary">{TRACE_VIEW.noVersions}</p>
        )}
      </Panel>

      <Panel title={TRACE_VIEW.steps}>
        <ol className="flex flex-col" data-testid="trace-steps">
          {steps.map((step, i) => {
            const { icon: Icon, className } = STATUS[step.status];
            const isDeciding = step === deciding;
            // Per unit scores (rerank) are keyed by unit id, so the summary keeps only the named scores.
            const scores = Object.entries(step.scores ?? {}).filter(([key]) => full || !namesInternals(key));
            const last = i === steps.length - 1;
            const detail = full ? step.detail : summaryDetail(step, trace.risk);
            return (
              <li
                key={`${step.name}-${i}`}
                data-step={step.name}
                data-status={step.status}
                data-deciding={isDeciding}
                className="relative flex gap-3 pb-4 last:pb-0"
              >
                {last ? null : <span aria-hidden="true" className="absolute top-6 bottom-0 left-2 w-px bg-line" />}
                <span className="relative mt-0.5 flex size-4 shrink-0 items-center justify-center bg-surface">
                  <Icon {...ICON_INLINE} className={className} />
                </span>
                <div className={cn("flex min-w-0 flex-1 flex-col gap-1 rounded-md", isDeciding && "bg-canvas px-3 py-2")}>
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                    <span className="text-body font-semibold text-ink">{stepLabel(step.name)}</span>
                    <span className="font-mono text-caption text-ink-muted">{step.name}</span>
                    <span className={cn("text-caption font-semibold", className)}>{TRACE_VIEW.status[step.status]}</span>
                    <span className="ml-auto font-mono text-caption text-ink-secondary tabular-nums">{TRACE_VIEW.ms(step.ms)}</span>
                  </div>
                  {isDeciding ? (
                    <span className="inline-flex w-fit items-center rounded-md border border-line-strong bg-surface px-2 text-caption font-semibold text-ink">
                      {TRACE_VIEW.decidingBadge}
                    </span>
                  ) : null}
                  {detail ? <p className="text-dense break-words text-ink-secondary">{detail}</p> : null}
                  {scores.length ? (
                    <p className="text-caption text-ink-secondary">
                      <span className="font-semibold">{TRACE_VIEW.scores}: </span>
                      <span className="font-mono">{scores.map(([k, v]) => `${k} ${formatScore(v)}`).join(", ")}</span>
                    </p>
                  ) : null}
                  {full && step.unitIds?.length ? (
                    <p className="text-caption text-ink-secondary">
                      <span className="font-semibold">{TRACE_VIEW.unitIds}: </span>
                      <span className="font-mono break-all">{step.unitIds.join(", ")}</span>
                    </p>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ol>
      </Panel>
    </div>
  );
}
