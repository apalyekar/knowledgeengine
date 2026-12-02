import type { AnswerResponse } from "@/lib/answer/answer";
import { confidenceLevel, decidingStepIndex, isHandoff, modelLabel, sortSteps, summaryDetail, toMemberAnswer, urgentLines } from "@/lib/answer/channelView";
import { CRISIS_FALLBACK, HANDOFF_FALLBACK, TRACE_COPY } from "@/lib/copy/answer";
import { TRACE_VIEW } from "@/lib/copy/channels";
import type { Trace, TraceStep } from "@/lib/domain/schemas";

const script = (unitId: string, lines: string[]) => ({ unitId, version: 2, title: "Script", usage: "disclaimer" as const, lines, verbatim: true as const });

function response(over: Partial<AnswerResponse> = {}): AnswerResponse {
  return {
    traceId: "tr_0123456789abcdef01234567",
    kb: "pharmacy",
    language: "en",
    abstained: false,
    answer: "Tier 2 covers generic drugs.",
    citations: [{ unitId: "u_tiers", version: 3, title: "How drug tiers set your cost", sourceOfRecord: "RX PRC 014", quote: "" }],
    scripts: [script("u_disc", ["Prices are estimates."])],
    task: { unitId: "u_task", version: 1, title: "Task", trigger: "t", inputs: [], steps: [] },
    confidence: { retrieval: 0.8, grounding: 0.9 },
    stale: true,
    risk: { tier: "R1", decidedBy: "model", expedited: false },
    handoff: null,
    ...over,
  };
}

describe("toMemberAnswer", () => {
  it("keeps the answer, the verbatim lines and title plus version sources, and drops ids, tiers, trace, task and stale", () => {
    const m = toMemberAnswer(response());
    expect(m).toEqual({
      kind: "answer",
      language: "en",
      text: "Tier 2 covers generic drugs.",
      verbatim: [["Prices are estimates."]],
      sources: [{ title: "How drug tiers set your cost", version: 3 }],
      suggestions: [],
    });
    const json = JSON.stringify(m);
    for (const hidden of ["u_tiers", "u_disc", "u_task", "tr_", "R1", "RX PRC", "stale"]) expect(json).not.toContain(hidden);
  });

  it("shows the source line by default and when the setting is on, and leaves it out when off", () => {
    const sources = [{ title: "How drug tiers set your cost", version: 3 }];
    expect(toMemberAnswer(response()).sources).toEqual(sources);
    expect(toMemberAnswer(response(), { showSources: true }).sources).toEqual(sources);
    const off = toMemberAnswer(response(), { showSources: false });
    expect(off.sources).toEqual([]);
    // Everything else is unchanged: the answer and the approved lines still go out.
    expect(off).toMatchObject({ kind: "answer", text: "Tier 2 covers generic drugs.", verbatim: [["Prices are estimates."]] });
  });

  it("shows a handoff as the approved script only, so its lines are not repeated", () => {
    const r = response({
      answer: "Line one. Line two.",
      scripts: [script("u_handoff", ["Line one.", "Line two."])],
      risk: { tier: "R3", category: "appeal", decidedBy: "rule", expedited: false },
      handoff: { routeTo: "Appeals team", scriptUnitId: "u_handoff" },
      citations: [],
    });
    expect(toMemberAnswer(r)).toEqual({ kind: "handoff", language: "en", text: "", verbatim: [["Line one.", "Line two."]], sources: [], suggestions: [] });
  });

  it("marks urgent safety and falls back to the committed crisis message when no script came back", () => {
    const r = response({
      language: "es",
      scripts: [],
      citations: [],
      risk: { tier: "R4", category: "safety", decidedBy: "rule", expedited: false },
      handoff: { routeTo: "Crisis", scriptUnitId: "" },
    });
    const m = toMemberAnswer(r);
    expect(m.kind).toBe("urgent");
    expect(m.verbatim).toEqual([CRISIS_FALLBACK.es]);
    expect(m.verbatim.flat().join(" ")).toContain("988");
  });

  it("uses the committed handoff message for an R3 with no script", () => {
    const r = response({ scripts: [], risk: { tier: "R3", category: "fraud", decidedBy: "rule", expedited: false }, handoff: { routeTo: "SIU", scriptUnitId: "" } });
    expect(toMemberAnswer(r).verbatim).toEqual([HANDOFF_FALLBACK.en]);
  });

  it("shows abstentions without sources and errors with the calm copy only", () => {
    const abstained = toMemberAnswer(response({ abstained: true, answer: "No approved answer.", scripts: [] }));
    expect(abstained).toMatchObject({ kind: "abstained", sources: [], verbatim: [] });
    expect(toMemberAnswer(response({ abstained: true, error: "ai_cap", answer: "Limit reached." }))).toEqual({
      kind: "error",
      language: "en",
      text: "Limit reached.",
      verbatim: [],
      sources: [],
      suggestions: [],
    });
  });

  it("carries topics to tap and the repeat flag only on a decline", () => {
    const topics = [{ label: "Replacing a lost member ID card", question: "I lost my member card." }];
    const declined = toMemberAnswer(response({ abstained: true, answer: "Still nothing.", scripts: [], suggestions: topics, repeat: true }));
    expect(declined).toMatchObject({ kind: "abstained", suggestions: topics, repeat: true });
    const answered = toMemberAnswer(response({ suggestions: topics, repeat: true }));
    expect(answered.suggestions).toEqual([]);
    expect(answered).not.toHaveProperty("repeat");
    const handoff = toMemberAnswer(response({ suggestions: topics, handoff: { routeTo: "Member Services", scriptUnitId: "u_x" }, risk: { tier: "R3", category: "contact_request", decidedBy: "rule", expedited: false } }));
    expect(handoff.suggestions).toEqual([]);
  });
});

describe("advocate helpers", () => {
  it("treats R3 and R4 as approved processes", () => {
    expect(isHandoff(response())).toBe(false);
    expect(isHandoff(response({ handoff: { routeTo: "x", scriptUnitId: "y" } }))).toBe(true);
    expect(isHandoff(response({ risk: { tier: "R4", decidedBy: "rule", expedited: false } }))).toBe(true);
  });

  it("serves the safety script lines, or the committed crisis copy when none came back", () => {
    expect(urgentLines(response({ scripts: [script("u_safe", ["Call 988."])] }))).toEqual({ lines: ["Call 988."], fallback: false });
    expect(urgentLines(response({ scripts: [] }))).toEqual({ lines: CRISIS_FALLBACK.en, fallback: true });
  });

  it("labels confidence from the grounding score", () => {
    expect(confidenceLevel({ retrieval: 0.5, grounding: 0.9 })).toBe("high");
    expect(confidenceLevel({ retrieval: 0.5, grounding: 0.75 })).toBe("medium");
    expect(confidenceLevel({ retrieval: 0.5, grounding: 0.6 })).toBe("low");
    expect(confidenceLevel({ retrieval: null, grounding: null })).toBeNull();
  });
});

const step = (name: string, startedAt: string, status: TraceStep["status"] = "ok"): TraceStep => ({ name, startedAt, ms: 1, status, detail: "" });
const trace = (steps: TraceStep[], decision: Trace["decision"], risk?: Trace["risk"]) => ({ steps, decision, ...(risk ? { risk } : {}) });
const T = "2026-11-30T10:00:00.000Z";

describe("trace view helpers", () => {
  it("orders steps by start time and keeps the recorded order for ties", () => {
    const steps = [
      step("risk.classify", "2026-11-30T10:00:01.000Z"),
      step("router", "2026-11-30T10:00:00.500Z"),
      step("a", "2026-11-30T10:00:02.000Z"),
      step("b", "2026-11-30T10:00:02.000Z"),
    ];
    expect(sortSteps(steps).map((s) => s.name)).toEqual(["router", "risk.classify", "a", "b"]);
  });

  it("finds the step that decided the outcome", () => {
    expect(decidingStepIndex(trace([step("guardrail.input", T, "blocked"), step("x", T, "abstain")], "abstained"))).toBe(0);
    expect(decidingStepIndex(trace([step("threshold", T, "abstain"), step("answer", T, "ok")], "abstained"))).toBe(0);
    const r4 = trace([step("risk.rules", T), step("risk", T), step("render", T)], "answered", { tier: "R4", decidedBy: "rule", expedited: false });
    expect(decidingStepIndex(r4)).toBe(1);
    const r0 = trace([step("guardrail.citations", T), step("guardrail.grounding", T), step("render", T)], "answered", { tier: "R0", decidedBy: "model", expedited: false });
    expect(decidingStepIndex(r0)).toBe(1);
  });
});

describe("summaryDetail", () => {
  const appeal = { tier: "R3" as const, category: "appeal", decidedBy: "rule", expedited: false };
  const d = (name: string, detail: string, status: TraceStep["status"] = "ok") => ({ ...step(name, T, status), detail });

  it("names the category instead of tier codes and never shows unit ids", () => {
    const steps = [
      d("risk.rules", TRACE_COPY.ruleMatch("R3", "appeal")),
      d("risk.classify", "The classifier (risk.v2) chose R0."),
      d("risk", TRACE_COPY.riskDecided("R3", "appeal", "policy rules")),
      d("render", TRACE_COPY.scriptRendered("u_handoff_appeal_en", 1)),
      d("guardrail.disclaimer", TRACE_COPY.disclaimerAttached("u_rx-pricing_v1_0_en@1")),
      d("guardrail.citations", TRACE_COPY.citationsOutside("u_x@2"), "abstain"),
      d("missing_script", TRACE_COPY.missingScript("u_safety_crisis_en"), "error"),
      d("custom", "Something about u_secret_unit."),
      d("handoff", TRACE_COPY.handoffLogged("Appeals team")),
    ];
    const out = steps.map((s) => summaryDetail(s, appeal));
    for (const text of out) {
      expect(text).not.toMatch(/\bR[0-4]\b/);
      expect(text).not.toMatch(/\bu_/);
    }
    expect(out[2]).toBe(TRACE_VIEW.summaryDetails.riskDecided("Coverage decision or appeal"));
    expect(out[7]).toBe("");
    expect(out[8]).toBe(TRACE_COPY.handoffLogged("Appeals team"));
    expect(summaryDetail(d("risk.rules", TRACE_COPY.noRuleMatch), undefined)).toBe(TRACE_COPY.noRuleMatch);
    expect(summaryDetail(d("risk", "Tier R0, decided by the classifier."), { tier: "R0", decidedBy: "model", expedited: false })).toBe(
      TRACE_VIEW.summaryDetails.riskGeneral,
    );
  });
});

describe("member source line and model names", () => {
  it("shows members every source, primary first, so a price from a second unit keeps its source", () => {
    const r = response({
      citations: [
        { unitId: "u_a", version: 1, title: "Understanding Drug Tiers and Copays", sourceOfRecord: null, quote: "" },
        { unitId: "u_b", version: 1, title: "Preferred and Standard Pharmacy Pricing", sourceOfRecord: null, quote: "" },
      ],
    });
    expect(toMemberAnswer(r).sources).toEqual([
      { title: "Understanding Drug Tiers and Copays", version: 1 },
      { title: "Preferred and Standard Pharmacy Pricing", version: 1 },
    ]);
  });

  it("writes model ids as product names", () => {
    expect(modelLabel("gemini-3.5-flash")).toBe("Gemini 3.5 Flash");
    expect(modelLabel("fake-model")).toBe("Fake Model");
    expect(modelLabel("gemini-3.5-flash")).not.toMatch(/-/);
  });
});
