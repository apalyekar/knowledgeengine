import type { AuditEvent } from "@/lib/domain/schemas";
import { getMemoryStore } from "@/lib/db/memoryStore";
import { usagePath, ws } from "@/lib/db/paths";
import { PERSONAS } from "@/lib/auth/personas";
import { actionLabel, channelLabel } from "@/lib/platform/labels";
import { auditFilters, filterAudit, pageParam, paginate } from "@/lib/platform/lists";
import { answerStats, loadOverview, percentile, type TraceRow } from "@/lib/platform/overview";
import { diffPolicies } from "@/lib/platform/riskPolicyView";
import { TOUR_STEPS } from "@/lib/tour/tour";
import committedPolicy from "@/seed/riskPolicy.json";

const NOW = new Date("2026-11-30T15:00:00.000Z");
const trace = (over: Partial<TraceRow>): TraceRow => ({ decision: "answered", createdAt: "2026-11-30T10:00:00.000Z", totalMs: 1000, estCostUsd: 0.001, ...over });

describe("percentile", () => {
  it("uses the nearest rank", () => {
    expect(percentile([], 95)).toBeNull();
    expect(percentile([5], 95)).toBe(5);
    const hundred = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(hundred, 95)).toBe(95);
    expect(percentile([...hundred].reverse(), 95)).toBe(95);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
  });
});

describe("answerStats", () => {
  it("counts only today's traces, in UTC", () => {
    const stats = answerStats(
      [
        trace({ totalMs: 800 }),
        trace({ decision: "abstained", totalMs: 2000, estCostUsd: 0.0005 }),
        trace({ createdAt: "2026-11-29T23:59:59.000Z", totalMs: 99_000 }),
        trace({ createdAt: undefined }),
        trace({ totalMs: undefined, estCostUsd: 0 }),
      ],
      NOW,
    );
    expect(stats).toEqual({ questions: 3, answered: 2, abstained: 1, abstainRate: 1 / 3, p95Ms: 2000, timed: 2, estCostUsd: 0.0015 });
  });

  it("leaves out the seed's sample traces", () => {
    expect(answerStats([trace({ sample: true, decision: "abstained" }), trace({ sample: true })], NOW)).toMatchObject({ questions: 0, abstainRate: null, p95Ms: null });
    expect(answerStats([trace({ sample: true, decision: "abstained" }), trace({ totalMs: 900 })], NOW)).toMatchObject({ questions: 1, answered: 1, abstained: 0 });
  });

  it("reports no rate and no percentile with no questions", () => {
    expect(answerStats([], NOW)).toMatchObject({ questions: 0, abstainRate: null, p95Ms: null, estCostUsd: 0 });
  });
});

describe("loadOverview", () => {
  it("reads traces, open drift alerts and today's usage against the caps", async () => {
    process.env.STORE = "memory";
    const store = getMemoryStore();
    const wsId = `w-overview-${Date.now()}`;
    await store.set(ws(wsId).trace("t1"), trace({}));
    await store.set(ws(wsId).driftAlert("a1"), { status: "open" });
    await store.set(ws(wsId).driftAlert("a2"), { status: "resolved" });
    await store.set(usagePath(`2026-11-30_${wsId}`), { calls: 12, day: "2026-11-30", workspaceId: wsId });
    await store.set(usagePath("2026-11-30"), { calls: 340, day: "2026-11-30" });
    const o = await loadOverview(wsId, NOW);
    expect(o).toMatchObject({ questions: 1, openDriftAlerts: 1, usage: { workspace: 12, workspaceCap: 600, global: 340, globalCap: 6000, presenter: false } });
  });
});

describe("lists", () => {
  const ev = (action: string, actorId: string, at: string): AuditEvent => ({
    action,
    actorId,
    actorRole: "x",
    targetType: "unit",
    targetId: "u1",
    before: null,
    after: null,
    at,
  });
  const events = [
    ev("unit_submitted", "priya", "2026-11-30T09:00:00.000Z"),
    ev("review_approved", "marcus", "2026-11-30T10:00:00.000Z"),
    ev("unit_submitted", "priya", "2026-11-29T09:00:00.000Z"),
  ];

  it("filters the audit log by action, person and UTC day, newest first", () => {
    expect(filterAudit(events, {}).map((e) => e.at)).toEqual([events[1].at, events[0].at, events[2].at]);
    expect(filterAudit(events, { action: "unit_submitted" })).toHaveLength(2);
    expect(filterAudit(events, { actor: "marcus" })).toEqual([events[1]]);
    expect(filterAudit(events, { action: "unit_submitted", date: "2026-11-29" })).toEqual([events[2]]);
  });

  it("reads only well formed filters from the address", () => {
    expect(auditFilters({ action: "unit_submitted", actor: " priya ", date: "2026-11-30" })).toEqual({
      action: "unit_submitted",
      actor: "priya",
      date: "2026-11-30",
    });
    expect(auditFilters({ action: "", date: "yesterday" })).toEqual({ action: undefined, actor: undefined, date: undefined });
    expect(auditFilters({ action: ["a", "b"] }).action).toBe("a");
  });

  it("pages, keeping a page past the end on the last page", () => {
    const items = Array.from({ length: 60 }, (_, i) => i);
    expect(paginate(items, 1)).toMatchObject({ page: 1, pages: 3, total: 60, items: items.slice(0, 25) });
    expect(paginate(items, 9).page).toBe(3);
    expect(paginate([], 1)).toMatchObject({ page: 1, pages: 1, total: 0, items: [] });
    expect(pageParam("2")).toBe(2);
    expect(pageParam("0")).toBe(1);
    expect(pageParam("x")).toBe(1);
    expect(pageParam(undefined)).toBe(1);
  });
});

describe("labels", () => {
  it("reads audit actions as sentences, with fixed names where needed", () => {
    expect(actionLabel("unit_submitted")).toBe("Unit submitted");
    expect(actionLabel("demo_state_loaded")).toBe("Demo state loaded");
    expect(actionLabel("api_key_created")).toBe("API key created");
    expect(actionLabel("denied")).toBe("Action refused");
    expect(actionLabel("unit_taken_offline")).toBe("Unit taken offline");
    expect(channelLabel("member")).toBe("Member chat");
    expect(channelLabel("other")).toBe("other");
  });
});

describe("diffPolicies", () => {
  const base = committedPolicy as unknown as Parameters<typeof diffPolicies>[0];

  it("finds nothing between a policy and itself", () => {
    expect(diffPolicies(base, structuredClone(base))).toEqual({ rules: [], routes: [], tiersChanged: false });
  });

  it("lists added and removed phrases per rule and route changes", () => {
    const next = structuredClone(base);
    const appeal = next.rules.find((r) => r.category === "appeal" && r.language === "en")!;
    const dropped = appeal.phrases[0];
    appeal.phrases = [...appeal.phrases.slice(1), "please review my coverage again"];
    next.categoryMap.appeal = { ...next.categoryMap.appeal, routeTo: "Appeals desk" };
    const diff = diffPolicies(base, next);
    expect(diff.rules).toEqual([
      expect.objectContaining({ tier: "R3", category: "appeal", language: "en", kind: "changed", addedPhrases: ["please review my coverage again"], removedPhrases: [dropped] }),
    ]);
    expect(diff.routes).toEqual([expect.objectContaining({ kind: "changed", category: "appeal", to: expect.objectContaining({ routeTo: "Appeals desk" }) })]);
    expect(diff.tiersChanged).toBe(false);
  });
});

describe("tour steps", () => {
  it("offer only personas that exist", () => {
    for (const s of TOUR_STEPS) for (const id of s.personaIds) expect(PERSONAS.map((p) => p.id)).toContain(id);
  });
});
