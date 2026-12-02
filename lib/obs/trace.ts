import { randomUUID } from "node:crypto";
import { ws } from "@/lib/db/paths";
import { getStore } from "@/lib/db/store";
import type { Trace, TraceStep } from "@/lib/domain/schemas";
import { logAnswer } from "./logger";
import { endAnswerSpan, flushTelemetry, recordStepSpan, startAnswerSpan, type AnswerSpan } from "./otel";

export type TraceMeta = {
  workspaceId: string;
  channel: string;
  persona: string;
  /** Scrubbed question only (spec 9.6). Never the raw text. */
  question: string;
  language: string;
  kb: string;
};

/** What a step summary may set on the recorded step. */
export type StepSummary = Partial<Pick<TraceStep, "status" | "detail" | "scores" | "unitIds">>;

/** Extra answer facts saved on the trace and in the log line. */
export type TraceOutcome = {
  versions?: Record<string, string>;
  model?: string;
  risk?: Trace["risk"];
  units?: string[];
  scores?: Record<string, number>;
};

/** Estimated model price per million tokens, in US dollars. Overridable because list prices change. */
const priceIn = () => Number(process.env.GEMINI_PRICE_IN_PER_M) || 0.3;
const priceOut = () => Number(process.env.GEMINI_PRICE_OUT_PER_M) || 2.5;

/** Generation cost only: model input and output tokens at list price. Search, DLP and Model Armor are not included. */
export function estimateCostUsd(tokensIn: number, tokensOut: number): number {
  return Math.round(((tokensIn * priceIn() + tokensOut * priceOut()) / 1_000_000) * 1e6) / 1e6;
}

export const newTraceId = () => `tr_${randomUUID().replace(/-/g, "").slice(0, 24)}`;

export class TraceBuilder {
  readonly traceId = newTraceId();
  readonly steps: TraceStep[] = [];
  private readonly t0 = Date.now();
  private readonly createdAt = new Date().toISOString();
  private tokensIn = 0;
  private tokensOut = 0;
  private finished: Trace | null = null;
  private readonly answerSpan: AnswerSpan | null;

  constructor(public meta: TraceMeta) {
    this.answerSpan = startAnswerSpan(this.t0, {
      "ae.step": "answer",
      "ae.trace_id": this.traceId,
      "ae.ws": meta.workspaceId,
      "ae.channel": meta.channel,
    });
  }

  /** Updates trace metadata learned along the way (scrubbed question, language, knowledge base). */
  set(patch: Partial<TraceMeta>): void {
    this.meta = { ...this.meta, ...patch };
  }

  /**
   * Runs one step and records it. `summarize` can set the status (for example "blocked" or "abstain"), detail,
   * scores and unit ids. A throw is recorded as an error step and rethrown.
   */
  async step<T>(name: string, fn: () => Promise<T>, summarize?: (r: T) => StepSummary | object): Promise<T> {
    const startedAt = new Date().toISOString();
    const t = Date.now();
    try {
      const result = await fn();
      const s = (summarize?.(result) ?? {}) as StepSummary;
      this.add({ name, startedAt, ms: Date.now() - t, status: s.status ?? "ok", detail: s.detail ?? "", ...pick(s) });
      return result;
    } catch (e) {
      this.add({ name, startedAt, ms: Date.now() - t, status: "error", detail: errorDetail(e) });
      throw e;
    }
  }

  /** Records a step made elsewhere (retrieval, router, risk) or a decision with no work of its own. */
  add(step: TraceStep): void {
    this.steps.push(step);
    // One span per step, built from the step's own start and length, so steps that ran side by side overlap in
    // the trace view. Step detail text is never exported: some of it echoes the rewritten question.
    const start = Date.parse(step.startedAt);
    recordStepSpan(this.answerSpan, step.name, Number.isFinite(start) ? start : Date.now() - step.ms, step.ms, step.status, {
      "ae.ws": this.meta.workspaceId,
      "ae.channel": this.meta.channel,
      "ae.step": step.name,
      "ae.status": step.status,
      ...scoreAttributes(step.scores),
      ...(step.unitIds ? { "ae.unit_count": step.unitIds.length } : {}),
    });
  }

  /** Records a zero length step now. */
  note(name: string, status: TraceStep["status"], detail: string, extra: Pick<TraceStep, "scores" | "unitIds"> = {}): void {
    this.add({ name, startedAt: new Date().toISOString(), ms: 0, status, detail, ...extra });
  }

  addTokens(tokensIn: number, tokensOut: number): void {
    this.tokensIn += tokensIn;
    this.tokensOut += tokensOut;
  }

  /**
   * Completes the trace: saves it to `traces/{traceId}` in the workspace and writes one structured log line.
   * Never throws; a failed save is logged so the answer still reaches the caller. Only the first call counts.
   */
  async finish(decision: Trace["decision"], reason?: string, outcome: TraceOutcome = {}): Promise<Trace> {
    if (this.finished) return this.finished;
    const totalMs = Date.now() - this.t0;
    const trace: Trace = {
      traceId: this.traceId,
      ...this.meta,
      steps: this.steps,
      decision,
      tokens: this.tokensIn + this.tokensOut,
      estCostUsd: estimateCostUsd(this.tokensIn, this.tokensOut),
      createdAt: this.createdAt,
      totalMs,
      tokensIn: this.tokensIn,
      tokensOut: this.tokensOut,
    };
    if (reason) trace.reason = reason;
    if (outcome.versions) trace.versions = outcome.versions;
    if (outcome.model) trace.model = outcome.model;
    if (outcome.risk) trace.risk = outcome.risk;
    if (outcome.units) trace.units = outcome.units;
    if (outcome.scores) trace.scores = outcome.scores;
    this.finished = trace;

    let saved = true;
    try {
      await getStore().set(ws(this.meta.workspaceId).trace(this.traceId), stripUndefined(trace));
    } catch (e) {
      saved = false;
      console.error("Trace save failed", this.traceId, e instanceof Error ? e.name : "error");
    }
    const failed = this.steps.some((s) => s.status === "error");
    endAnswerSpan(this.answerSpan, this.t0 + totalMs, failed, {
      "ae.status": failed ? "error" : decision,
      "ae.kb": this.meta.kb,
      "ae.abstained": decision === "abstained",
      ...(reason ? { "ae.reason": reason } : {}),
      ...(outcome.risk ? { "ae.risk_tier": outcome.risk.tier } : {}),
      ...scoreAttributes(outcome.scores),
      "ae.tokens_in": this.tokensIn,
      "ae.tokens_out": this.tokensOut,
      "ae.est_cost_usd": trace.estCostUsd,
    });
    const latencyMs: Record<string, number> = {};
    for (const s of this.steps) latencyMs[s.name] = (latencyMs[s.name] ?? 0) + s.ms;
    logAnswer(
      {
        traceId: this.traceId,
        workspaceId: this.meta.workspaceId,
        channel: this.meta.channel,
        kb: this.meta.kb,
        abstained: decision === "abstained",
        reason: reason ?? null,
        unitIds: outcome.units ?? [],
        scores: outcome.scores ?? {},
        latencyMs,
        tokensIn: this.tokensIn,
        tokensOut: this.tokensOut,
        estCostUsd: trace.estCostUsd,
      },
      !saved || failed ? "WARNING" : "INFO",
    );
    // Not awaited: Cloud Run keeps CPU allocated (no throttling) and the answer must not wait on Cloud Trace.
    void flushTelemetry(1000);
    return trace;
  }
}

export function startTrace(meta: TraceMeta): TraceBuilder {
  return new TraceBuilder(meta);
}

/** Numeric scores as `ae.score.<name>` span attributes. Anything that is not a finite number is left out. */
function scoreAttributes(scores: Record<string, number> | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(scores ?? {})) if (Number.isFinite(v)) out[`ae.score.${k}`] = v;
  return out;
}

function pick(s: StepSummary): Pick<TraceStep, "scores" | "unitIds"> {
  const out: Pick<TraceStep, "scores" | "unitIds"> = {};
  if (s.scores) out.scores = s.scores;
  if (s.unitIds) out.unitIds = s.unitIds;
  return out;
}

/** A short, safe description of a failure: the error class only, never a message that could echo input. */
function errorDetail(e: unknown): string {
  const name = e instanceof Error ? e.name : "Error";
  return `This step failed (${name}).`;
}

/** Firestore rejects undefined values. */
function stripUndefined<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
