import { SpanStatusCode, trace, ROOT_CONTEXT, type Attributes, type Span, type Tracer } from "@opentelemetry/api";
import { resourceFromAttributes } from "@opentelemetry/resources";
import {
  BasicTracerProvider,
  BatchSpanProcessor,
  SimpleSpanProcessor,
  type SpanExporter,
} from "@opentelemetry/sdk-trace-base";

/**
 * OpenTelemetry for the answer pipeline (spec 7.16). One `answer` span per answer with one child span per trace
 * step. Spans carry only ids, decisions, scores and timings: never the question, an answer, step detail text,
 * a key or anything personal.
 *
 * The provider is private and is not registered globally. Spans are started with an explicit parent and never made
 * the active context, so the AsyncLocalStorage deadline in `lib/ai/deadline.ts` and any other library that uses
 * the OpenTelemetry API (the Firestore client, for one) behave exactly as before.
 *
 * Every function here swallows its own failures. Telemetry must never fail an answer.
 */

const TRACER_NAME = "answer-engine";
const KEY = Symbol.for("answer-engine.otel");

type State = { provider: BasicTracerProvider | null; exporting: boolean };

/** Kept on globalThis because the instrumentation hook and route handlers may load separate copies of this module. */
function state(): State {
  const g = globalThis as unknown as Record<symbol, State | undefined>;
  return (g[KEY] ??= { provider: null, exporting: false });
}

function makeProvider(processor: SimpleSpanProcessor | BatchSpanProcessor): BasicTracerProvider {
  return new BasicTracerProvider({
    resource: resourceFromAttributes({ "service.name": process.env.K_SERVICE || "answer-engine" }),
    spanProcessors: [processor],
  });
}

/** Cloud Trace only with a real project and a real store; local runs and tests export nothing. */
export function exportsToCloudTrace(env: Record<string, string | undefined> = process.env): boolean {
  return !!env.GCP_PROJECT_ID && env.STORE !== "memory";
}

/**
 * Starts the exporter once per server instance. Called from `instrumentation.ts`. With no project (or the memory
 * store) there is no exporter and spans go nowhere. A failure to start leaves telemetry off and the app running.
 */
export async function initTelemetry(): Promise<void> {
  const s = state();
  if (s.provider || !exportsToCloudTrace()) return;
  try {
    const { TraceExporter } = await import("@google-cloud/opentelemetry-cloud-trace-exporter");
    const exporter = new TraceExporter({ projectId: process.env.GCP_PROJECT_ID });
    // Short delay: Cloud Run slows the CPU between requests, so spans should leave soon after an answer.
    s.provider = makeProvider(new BatchSpanProcessor(exporter, { scheduledDelayMillis: 1000, exportTimeoutMillis: 5000 }));
    s.exporting = true;
  } catch (e) {
    console.error("Telemetry exporter not started", e instanceof Error ? e.name : "error");
  }
}

/** Replaces the exporter with an in memory one (tests). Pass undefined to turn it off again. */
export function setSpanExporterForTest(exporter: SpanExporter | undefined): void {
  const s = state();
  s.provider = exporter ? makeProvider(new SimpleSpanProcessor(exporter)) : null;
  s.exporting = false;
}

/** The private tracer, or null when telemetry is off. Never the global tracer, which other libraries may own. */
function tracer(): Tracer | null {
  return state().provider?.getTracer(TRACER_NAME) ?? null;
}

/** Waits for pending spans to leave, at most `maxMs`. Resolves quietly on any failure. */
export async function flushTelemetry(maxMs: number): Promise<void> {
  const s = state();
  if (!s.provider || !s.exporting) return;
  let timer: NodeJS.Timeout | undefined;
  try {
    const limit = new Promise<void>((resolve) => (timer = setTimeout(resolve, maxMs)));
    await Promise.race([s.provider.forceFlush().catch(() => undefined), limit]);
  } catch {
    // Ignored on purpose.
  } finally {
    clearTimeout(timer);
  }
}

/** A started span with the context children attach to. */
export type AnswerSpan = { span: Span; ctx: ReturnType<typeof trace.setSpan> };

export function startAnswerSpan(startMs: number, attributes: Attributes): AnswerSpan | null {
  try {
    const t = tracer();
    if (!t) return null;
    const span = t.startSpan("answer", { startTime: startMs, attributes }, ROOT_CONTEXT);
    return { span, ctx: trace.setSpan(ROOT_CONTEXT, span) };
  } catch {
    return null;
  }
}

/** Records a finished step as a child span with its real start and length. */
export function recordStepSpan(
  parent: AnswerSpan | null,
  name: string,
  startMs: number,
  ms: number,
  status: string,
  attributes: Attributes,
): void {
  if (!parent) return;
  try {
    const span = tracer()?.startSpan(name, { startTime: startMs, attributes }, parent.ctx);
    if (!span) return;
    if (status === "error") span.setStatus({ code: SpanStatusCode.ERROR });
    span.end(startMs + Math.max(0, ms));
  } catch {
    // Ignored on purpose.
  }
}

export function endAnswerSpan(parent: AnswerSpan | null, endMs: number, failed: boolean, attributes: Attributes): void {
  if (!parent) return;
  try {
    parent.span.setAttributes(attributes);
    if (failed) parent.span.setStatus({ code: SpanStatusCode.ERROR });
    parent.span.end(endMs);
  } catch {
    // Ignored on purpose.
  }
}
