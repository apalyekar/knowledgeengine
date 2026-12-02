import type { AuditEvent } from "@/lib/domain/schemas";
import { isRxSourceId, TOUR_STEPS, tourProgress, type TourAnswer } from "@/lib/tour/tour";

let clock = Date.parse("2026-11-30T09:00:00.000Z");
function ev(action: string, over: Partial<AuditEvent> = {}): AuditEvent {
  clock += 1000;
  return {
    actorId: "priya",
    actorRole: "author",
    action,
    targetType: "unit",
    targetId: "u_rx-pricing_v1_0_en",
    before: null,
    after: null,
    at: new Date(clock).toISOString(),
    ...over,
  };
}

const approve = (stage: string, unitId: string, actorId: string) =>
  ev("review_approved", { actorId, targetId: unitId, after: { status: "approved", stage, version: 1 } });

/** The lifecycle of spec 7.2, steps 1 to 6, as the real modules audit it. */
function lifecycle(): { events: AuditEvent[]; answers: TourAnswer[] } {
  const events = [
    ev("ingest_started", { targetType: "ingestJob", targetId: "job1", after: { fileName: "rx-pricing.md", kb: "pharmacy" } }),
    ev("ingest_completed", {
      targetType: "ingestJob",
      targetId: "job1",
      after: { fileName: "rx-pricing.md", sourceId: "rx-pricing", version: 1, status: "passed" },
    }),
    ev("unit_submitted", { targetId: "u_rx-pricing_v1_0_en", after: { status: "in_review", version: 1 } }),
    approve("peer", "u_rx-pricing_v1_0_en", "marcus"),
    ev("units_merged", {
      actorId: "dana",
      targetId: "u_rx-pricing_v1_2_en",
      after: { canonicalId: "u_rx-pricing_v1_2_en", retiredId: "u_call-scripts_v1_2_en" },
    }),
    approve("legal", "u_rx-pricing_v1_2_en", "dana"),
    approve("clinical", "u_rx-pricing_v1_1_en", "lena"),
    ev("drift_applied", { targetType: "source", targetId: "rx-pricing", after: { version: 2 } }),
  ];
  const answers: TourAnswer[] = [
    { channel: "advocate", decision: "answered", units: ["u_rx-pricing_v1_0_en", "u_rx-pricing_v1_2_en"] },
    { channel: "member", decision: "answered", units: ["u_rx-pricing_v1_0_en"] },
  ];
  return { events, answers };
}

const doneSteps = (progress: ReturnType<typeof tourProgress>) => progress.filter((p) => p.done).map((p) => p.step);

describe("tourProgress", () => {
  it("returns every step of spec 7.2 in order, none done for an empty log", () => {
    const progress = tourProgress([]);
    expect(progress.map((p) => p.step)).toEqual(TOUR_STEPS.map((s) => s.step));
    expect(progress.map((p) => p.step)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(doneSteps(progress)).toEqual([]);
  });

  it("ticks steps 1 to 6 in order as the lifecycle happens", () => {
    const { events, answers } = lifecycle();
    // Step 5 needs both answers; the rest follows the audit log one event at a time.
    const expectedAfter: Record<number, number[]> = {
      2: [],
      3: [1],
      4: [1, 2],
      5: [1, 2],
      6: [1, 2, 3],
      7: [1, 2, 3, 4],
      8: [1, 2, 3, 4, 6],
    };
    for (let n = 1; n <= events.length; n++) {
      if (expectedAfter[n]) expect(doneSteps(tourProgress(events.slice(0, n)))).toEqual(expectedAfter[n]);
    }
    expect(doneSteps(tourProgress(events, answers.slice(0, 1)))).toEqual([1, 2, 3, 4, 6]);
    expect(doneSteps(tourProgress(events, answers))).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("ticks steps 1 to 4 from Demo state loaded and nothing else", () => {
    const progress = tourProgress([ev("demo_state_loaded", { actorId: "jordan", targetType: "workspace", targetId: "w1" })]);
    expect(doneSteps(progress)).toEqual([1, 2, 3, 4]);
  });

  it("after Demo state loaded, pricing answers and drift on the seeded Rx source tick steps 5 and 6", () => {
    const events = [
      ev("demo_state_loaded", { targetType: "workspace", targetId: "w1" }),
      ev("drift_applied", { targetType: "source", targetId: "rx-pricing" }),
    ];
    const answers: TourAnswer[] = [
      { channel: "advocate", decision: "answered", units: ["u_rx-pricing_v1_0_en"] },
      { channel: "member", decision: "answered", units: ["u_rx-pricing_v1_0_es"] },
    ];
    expect(doneSteps(tourProgress(events, answers))).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("does not tick for work on other documents", () => {
    const events = [
      ev("unit_submitted", { targetId: "u_refill-procedure_v1_0_en" }),
      approve("peer", "u_refill-procedure_v1_0_en", "marcus"),
      approve("legal", "u_call-scripts_v1_0_en", "dana"),
      approve("clinical", "u_safety_crisis_en", "lena"),
      ev("drift_applied", { targetType: "source", targetId: "refill-procedure" }),
    ];
    const answers: TourAnswer[] = [
      { channel: "advocate", decision: "answered", units: ["u_refill-procedure_v1_0_en"] },
      { channel: "member", decision: "answered", units: ["u_refill-procedure_v1_0_en"] },
    ];
    expect(doneSteps(tourProgress(events, answers))).toEqual([]);
  });

  it("needs an Rx ingest before Rx units count, and an answered pricing question on both channels", () => {
    const noIngest = [ev("unit_submitted", { targetId: "u_rx-pricing_v1_0_en" })];
    expect(doneSteps(tourProgress(noIngest))).toEqual([]);

    const events = [ev("demo_state_loaded", { targetType: "workspace", targetId: "w1" })];
    const abstained: TourAnswer[] = [
      { channel: "advocate", decision: "abstained", units: [] },
      { channel: "member", decision: "answered", units: ["u_rx-pricing_v1_0_en"] },
    ];
    expect(doneSteps(tourProgress(events, abstained))).toEqual([1, 2, 3, 4]);
  });

  it("follows the Rx sample uploaded again after removal, and ignores other files starting with rx", () => {
    const again = [
      ev("ingest_completed", { targetType: "ingestJob", targetId: "j", after: { fileName: "rx-pricing.md", sourceId: "rx-pricing-2", version: 1 } }),
      ev("unit_submitted", { targetId: "u_rx-pricing-2_v1_0_en" }),
    ];
    expect(doneSteps(tourProgress(again))).toEqual([1]);
    const other = [
      ev("ingest_completed", { targetType: "ingestJob", targetId: "k", after: { fileName: "rx-notes.md", sourceId: "rx-notes", version: 1 } }),
      ev("unit_submitted", { targetId: "u_rx-notes_v1_0_en" }),
    ];
    expect(doneSteps(tourProgress(other))).toEqual([]);
  });

  it("ticks the optional step when the security screen stops an upload", () => {
    const events = [
      ev("ingest_stopped", { targetType: "ingestJob", targetId: "j", after: { step: "security_screen", fileName: "vendor-faq.md" } }),
      ev("ingest_stopped", { targetType: "ingestJob", targetId: "k", after: { step: "extract_text", fileName: "scan.pdf" } }),
    ];
    expect(doneSteps(tourProgress(events))).toEqual([7]);
    expect(doneSteps(tourProgress(events.slice(1)))).toEqual([]);
  });

  it("ignores events from before a reset", () => {
    const events = [ev("demo_state_loaded", { targetType: "workspace", targetId: "w1" }), ev("workspace_reset", { targetType: "workspace", targetId: "w1" })];
    expect(doneSteps(tourProgress(events))).toEqual([]);
  });

  it("orders events by time, whatever order the store returns", () => {
    const { events, answers } = lifecycle();
    expect(doneSteps(tourProgress([...events].reverse(), answers))).toEqual([1, 2, 3, 4, 5, 6]);
  });
});

describe("isRxSourceId", () => {
  it("matches the Rx pricing sample's source id only", () => {
    for (const id of ["rx-pricing", "rx-pricing-2", "rx-pricing-12"]) expect(isRxSourceId(id)).toBe(true);
    for (const id of ["rx", "rx-pricing-v2", "rxpricing", "rx-notes", "refill-procedure", "", undefined, 3]) expect(isRxSourceId(id)).toBe(false);
  });
});
