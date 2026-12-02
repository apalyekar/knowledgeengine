import { InMemorySpanExporter, type ReadableSpan, type SpanExporter } from "@opentelemetry/sdk-trace-base";
import { ExportResultCode } from "@opentelemetry/core";
import { remainingMs, withDeadline } from "@/lib/ai/deadline";
import { setLogSink } from "@/lib/obs/logger";
import { exportsToCloudTrace, setSpanExporterForTest } from "@/lib/obs/otel";
import { startTrace } from "@/lib/obs/trace";

const SECRET_QUESTION = "my member id is 12345 and my secret question";
const meta = { workspaceId: "ws_test", channel: "advocate", persona: "sam", question: "Question not stored.", language: "en", kb: "pharmacy" };
const ms = (s: ReadableSpan, t: "start" | "end") => (t === "start" ? s.startTime : s.endTime)[0] * 1000 + (t === "start" ? s.startTime : s.endTime)[1] / 1e6;

let exporter: InMemorySpanExporter;
let lines: string[];

beforeEach(() => {
  exporter = new InMemorySpanExporter();
  setSpanExporterForTest(exporter);
  lines = [];
  setLogSink((l) => lines.push(l));
});
afterEach(() => {
  setSpanExporterForTest(undefined);
  setLogSink(undefined);
});

describe("observability: spans and the answer log line", () => {
  it("opens one span per trace step, named as the step, nested under answer, with the step attributes", async () => {
    const t = startTrace(meta);
    await t.step("guardrail.input", async () => "ok", () => ({ detail: SECRET_QUESTION }));
    t.add({ name: "router", startedAt: new Date().toISOString(), ms: 12, status: "ok", detail: SECRET_QUESTION });
    t.add({ name: "retrieve.bm25", startedAt: new Date().toISOString(), ms: 5, status: "ok", detail: "", scores: { top: 0.8 }, unitIds: ["u1@1", "u2@1"] });
    t.note("render", "ok", SECRET_QUESTION);
    const trace = await t.finish("answered", undefined, { units: ["u1@1"], scores: { grounding: 0.9, top: 0.8 } });

    const spans = exporter.getFinishedSpans();
    const root = spans.find((s) => s.name === "answer")!;
    const children = spans.filter((s) => s !== root);
    expect(children.map((s) => s.name).sort()).toEqual(trace.steps.map((s) => s.name).sort());
    for (const c of children) {
      expect(c.parentSpanContext?.spanId).toBe(root.spanContext().spanId);
      expect(c.spanContext().traceId).toBe(root.spanContext().traceId);
      expect(c.attributes).toMatchObject({ "ae.ws": "ws_test", "ae.channel": "advocate", "ae.step": c.name, "ae.status": "ok" });
    }
    expect(children.find((s) => s.name === "retrieve.bm25")!.attributes).toMatchObject({ "ae.score.top": 0.8, "ae.unit_count": 2 });
    expect(root.attributes).toMatchObject({ "ae.ws": "ws_test", "ae.channel": "advocate", "ae.step": "answer", "ae.status": "answered", "ae.kb": "pharmacy", "ae.score.grounding": 0.9 });
    expect(JSON.stringify(spans.map((s) => s.attributes))).not.toContain("secret question");
  });

  it("shows steps that ran side by side as overlapping spans under the same parent", async () => {
    const t = startTrace(meta);
    await Promise.all([
      t.step("guardrail.input", () => new Promise((r) => setTimeout(r, 40))),
      t.step("guardrail.phi", () => new Promise((r) => setTimeout(r, 40))),
    ]);
    await t.finish("answered");
    const a = exporter.getFinishedSpans().find((s) => s.name === "guardrail.input")!;
    const b = exporter.getFinishedSpans().find((s) => s.name === "guardrail.phi")!;
    expect(ms(a, "start")).toBeLessThan(ms(b, "end"));
    expect(ms(b, "start")).toBeLessThan(ms(a, "end"));
    expect(a.parentSpanContext?.spanId).toBe(b.parentSpanContext?.spanId);
    const root = exporter.getFinishedSpans().find((s) => s.name === "answer")!;
    expect(ms(a, "start")).toBeGreaterThanOrEqual(ms(root, "start") - 1);
    expect(ms(a, "end")).toBeLessThanOrEqual(ms(root, "end") + 1);
  });

  it("marks a failed step as an error span without exporting the error message", async () => {
    const t = startTrace(meta);
    await expect(t.step("generate", async () => { throw new Error(SECRET_QUESTION); })).rejects.toThrow();
    await t.finish("abstained", "error");
    const spans = exporter.getFinishedSpans();
    expect(spans.find((s) => s.name === "generate")!.status.code).toBe(2);
    expect(spans.find((s) => s.name === "answer")!.attributes).toMatchObject({ "ae.status": "error", "ae.abstained": true, "ae.reason": "error" });
    expect(JSON.stringify(spans.map((s) => [s.attributes, s.status, s.events]))).not.toContain("secret question");
  });

  it("writes one log line with the documented fields and no question text", async () => {
    const t = startTrace(meta);
    t.addTokens(1000, 200);
    t.add({ name: "router", startedAt: new Date().toISOString(), ms: 7, status: "ok", detail: SECRET_QUESTION });
    t.add({ name: "router", startedAt: new Date().toISOString(), ms: 3, status: "ok", detail: "" });
    const trace = await t.finish("answered", undefined, { units: ["u1@2"], scores: { grounding: 0.9 } });
    expect(lines).toHaveLength(1);
    const line = JSON.parse(lines[0]);
    expect(Object.keys(line).sort()).toEqual(
      ["abstained", "channel", "estCostUsd", "kb", "latencyMs", "message", "reason", "scores", "severity", "tokensIn", "tokensOut", "traceId", "unitIds", "workspaceId"].sort(),
    );
    expect(line).toMatchObject({
      traceId: trace.traceId, workspaceId: "ws_test", channel: "advocate", kb: "pharmacy", abstained: false, reason: null,
      unitIds: ["u1@2"], scores: { grounding: 0.9 }, latencyMs: { router: 10 }, tokensIn: 1000, tokensOut: 200, estCostUsd: trace.estCostUsd,
    });
    expect(lines[0]).not.toContain("secret question");
  });

  it("never fails an answer when the exporter fails", async () => {
    const failing: SpanExporter = {
      export: (_s, cb) => cb({ code: ExportResultCode.FAILED, error: new Error("down") }),
      shutdown: async () => undefined,
    };
    setSpanExporterForTest(failing);
    const t = startTrace(meta);
    await t.step("generate", async () => 1);
    await expect(t.finish("answered")).resolves.toMatchObject({ decision: "answered" });
    expect(lines).toHaveLength(1);
  });

  it("keeps the answer deadline working inside and across steps", async () => {
    await withDeadline(5000, async () => {
      const t = startTrace(meta);
      await Promise.all([t.step("a", async () => remainingMs()), t.step("b", async () => remainingMs())]);
      expect(remainingMs()).toBeLessThanOrEqual(5000);
      expect(Number.isFinite(remainingMs())).toBe(true);
      await t.finish("answered");
    });
    expect(remainingMs()).toBe(Number.POSITIVE_INFINITY);
  });

  it("exports to Cloud Trace only with a project and a real store", () => {
    expect(exportsToCloudTrace({ GCP_PROJECT_ID: "p" })).toBe(true);
    expect(exportsToCloudTrace({ GCP_PROJECT_ID: "p", STORE: "memory" })).toBe(false);
    expect(exportsToCloudTrace({})).toBe(false);
  });
});
