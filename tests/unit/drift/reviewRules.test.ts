import type { Unit } from "@/lib/domain/schemas";
import { businessDateOf, endOfBusinessDay } from "@/lib/settings/businessDate";
import {
  autoOfflineReason,
  effectiveExpiresAt,
  effectiveReviewBy,
  offlineFrom,
  policyUnitIds,
  reviewExemption,
  reviewStatus,
  type ReviewRulesView,
} from "@/lib/drift/serving";
import {
  addMonths,
  DAY_MS,
  DEFAULT_REVIEW_RULES,
  DEFAULT_REVIEW_SETTINGS,
  defaultReviewBy,
  normalizeReviewSettings,
  ReviewRulesInput,
} from "@/lib/settings/reviewRules";

const NOW = Date.parse("2026-12-01T12:00:00.000Z");
const endDay = endOfBusinessDay;
const iso = (ms: number) => new Date(ms).toISOString();
const published = { version: 2 } as NonNullable<Unit["published"]>;

type Dated = Pick<Unit, "type" | "reviewBy" | "expiresAt" | "published">;
const unit = (over: Partial<Dated> = {}): Dated => ({ type: "article", reviewBy: iso(NOW + 90 * DAY_MS), expiresAt: null, published, ...over });

const flag: ReviewRulesView = DEFAULT_REVIEW_RULES;
const offline = (graceDays: 0 | 7 | 14 | 30 = 14): ReviewRulesView => ({
  graceDays,
  onOverdue: { article: "offline_after_grace", task: "offline_after_grace", script: "offline_after_grace" },
});

describe("review settings defaults and validation", () => {
  it("defaults to 12 months for every type, flag only, and a 14 day grace period", () => {
    expect(DEFAULT_REVIEW_RULES).toEqual({
      periodMonths: { article: 12, task: 12, script: 12 },
      onOverdue: { article: "flag", task: "flag", script: "flag" },
      graceDays: 14,
    });
  });

  it("accepts only the offered choices", () => {
    expect(ReviewRulesInput.safeParse(DEFAULT_REVIEW_RULES).success).toBe(true);
    expect(ReviewRulesInput.safeParse({ ...DEFAULT_REVIEW_RULES, graceDays: 10 }).success).toBe(false);
    expect(ReviewRulesInput.safeParse({ ...DEFAULT_REVIEW_RULES, periodMonths: { article: 1, task: 12, script: 12 } }).success).toBe(false);
    expect(ReviewRulesInput.safeParse({ ...DEFAULT_REVIEW_RULES, onOverdue: { article: "delete", task: "flag", script: "flag" } }).success).toBe(false);
    expect(ReviewRulesInput.safeParse({ ...DEFAULT_REVIEW_RULES, extra: true }).success).toBe(false);
    expect(ReviewRulesInput.safeParse({ ...DEFAULT_REVIEW_RULES, periodMonths: { article: 12, task: 12 } }).success).toBe(false);
  });

  it("reads a damaged document field by field, falling back to the defaults", () => {
    expect(normalizeReviewSettings(null)).toEqual(DEFAULT_REVIEW_SETTINGS);
    const s = normalizeReviewSettings({ periodMonths: { article: 6, task: "x" }, onOverdue: { script: "offline_after_grace", task: 3 }, graceDays: 99, version: 4 });
    expect(s.periodMonths).toEqual({ article: 6, task: 12, script: 12 });
    expect(s.onOverdue).toEqual({ article: "flag", task: "flag", script: "offline_after_grace" });
    expect(s.graceDays).toBe(14);
    expect(s.version).toBe(4);
  });

  it("adds calendar months, keeping the last day of a shorter month", () => {
    expect(addMonths(new Date("2026-01-31T09:00:00.000Z"), 1).toISOString()).toBe("2026-02-28T09:00:00.000Z");
    expect(addMonths(new Date("2026-12-01T09:00:00.000Z"), 12).toISOString()).toBe("2027-12-01T09:00:00.000Z");
    expect(defaultReviewBy("script", { periodMonths: { article: 12, task: 12, script: 3 } }, new Date(NOW))).toBe("2027-03-02T05:59:59.999Z");
  });
});

describe("autoOfflineReason: the one serving predicate", () => {
  it("keeps serving an overdue unit whose type is set to flag", () => {
    expect(autoOfflineReason(unit({ reviewBy: iso(NOW - 400 * DAY_MS) }), flag, false, NOW)).toBeNull();
  });

  it("keeps serving during the grace period, and stops exactly when its last day ends in Central Time", () => {
    const reviewBy = endDay("2026-11-17");
    const ends = Date.parse(endDay("2026-12-01"));
    expect(autoOfflineReason(unit({ reviewBy }), offline(14), false, ends - 1)).toBeNull();
    expect(autoOfflineReason(unit({ reviewBy }), offline(14), false, ends)).toBe("review");
    expect(autoOfflineReason(unit({ reviewBy }), offline(30), false, ends)).toBeNull();
  });

  it("counts grace in calendar days across both daylight saving changes", () => {
    // 1 March plus 14 days ends at midnight Central on 15 March, after clocks went forward on 14 March.
    expect(new Date(offlineFrom(unit({ reviewBy: endDay("2027-03-01") }), offline(14))!).toISOString()).toBe(endDay("2027-03-15"));
    expect(endDay("2027-03-15")).toBe("2027-03-16T04:59:59.999Z");
    // 1 November plus 14 days ends at midnight Central on 15 November, after clocks went back on 7 November.
    expect(new Date(offlineFrom(unit({ reviewBy: endDay("2027-11-01") }), offline(14))!).toISOString()).toBe("2027-11-16T05:59:59.999Z");
  });

  it("stops at the end of the review day with no grace period", () => {
    const reviewBy = endDay("2026-12-01");
    expect(autoOfflineReason(unit({ reviewBy }), offline(0), false, NOW)).toBeNull();
    expect(autoOfflineReason(unit({ reviewBy }), offline(0), false, Date.parse(reviewBy))).toBe("review");
  });

  it("reads an older date stored at any time of day as the end of that day", () => {
    // 5:50 pm Central on 1 December, as the seed stores it: serving continues until midnight.
    const u = unit({ expiresAt: "2026-12-01T23:50:00.000Z" });
    expect(autoOfflineReason(u, flag, false, Date.parse("2026-12-02T03:00:00.000Z"))).toBeNull();
    expect(autoOfflineReason(u, flag, false, Date.parse(endDay("2026-12-01")))).toBe("expired");
  });

  it("applies the policy of the unit's own type only", () => {
    const rules: ReviewRulesView = { graceDays: 0, onOverdue: { article: "flag", task: "flag", script: "offline_after_grace" } };
    const reviewBy = iso(NOW - DAY_MS);
    expect(autoOfflineReason(unit({ reviewBy, type: "article" }), rules, false, NOW)).toBeNull();
    expect(autoOfflineReason(unit({ reviewBy, type: "script" }), rules, false, NOW)).toBe("review");
  });

  it("stops an expired unit whatever its type's policy, once its expiry day ends", () => {
    expect(autoOfflineReason(unit({ expiresAt: endDay("2026-12-01") }), flag, false, NOW)).toBeNull();
    expect(autoOfflineReason(unit({ expiresAt: endDay("2026-12-01") }), flag, false, Date.parse(endDay("2026-12-01")))).toBe("expired");
    expect(autoOfflineReason(unit({ expiresAt: iso(NOW - DAY_MS), reviewBy: iso(NOW - 30 * DAY_MS) }), offline(0), false, NOW)).toBe("expired");
  });

  it("never stops an exempt unit (safety, handoff, contact), even when expired", () => {
    const u = unit({ reviewBy: iso(NOW - 400 * DAY_MS), expiresAt: iso(NOW - DAY_MS) });
    expect(autoOfflineReason(u, offline(0), true, NOW)).toBeNull();
    expect(reviewStatus(u, offline(0), true, NOW)).toBe("urgent");
    expect(reviewStatus(unit({ reviewBy: iso(NOW - DAY_MS) }), flag, true, NOW)).toBe("urgent");
  });

  it("does not apply to a unit that was never published", () => {
    expect(autoOfflineReason(unit({ published: null, expiresAt: iso(NOW - DAY_MS) }), flag, false, NOW)).toBeNull();
  });

  it("fails closed on an unreadable date", () => {
    expect(autoOfflineReason(unit({ reviewBy: "not a date" }), offline(30), false, NOW)).toBe("review");
    expect(autoOfflineReason(unit({ expiresAt: "not a date" }), flag, false, NOW)).toBe("expired");
  });
});

describe("dates that apply: the earlier of the working and published copies", () => {
  const approved = { ...published, reviewBy: iso(NOW - 20 * DAY_MS), expiresAt: null };

  it("a renewed date waits for publish: the approved earlier date still applies", () => {
    const renewed = unit({ reviewBy: iso(NOW + 365 * DAY_MS), published: approved });
    expect(effectiveReviewBy(renewed)).toBe(endDay(businessDateOf(approved.reviewBy)));
    expect(autoOfflineReason(renewed, offline(14), false, NOW)).toBe("review");
  });

  it("an earlier date on the working copy applies at once", () => {
    const sooner = unit({ expiresAt: iso(NOW - DAY_MS), published: { ...published, reviewBy: iso(NOW + 90 * DAY_MS), expiresAt: null } });
    expect(effectiveExpiresAt(sooner)).toBe(endDay(businessDateOf(NOW - DAY_MS)));
    expect(autoOfflineReason(sooner, flag, false, NOW)).toBe("expired");
  });

  it("clearing the expiry on the working copy waits for publish", () => {
    const cleared = unit({ expiresAt: null, published: { ...published, reviewBy: iso(NOW + 90 * DAY_MS), expiresAt: iso(NOW - DAY_MS) } });
    expect(autoOfflineReason(cleared, flag, false, NOW)).toBe("expired");
  });

  it("uses the working copy alone for copies published before dates were recorded", () => {
    expect(effectiveReviewBy(unit({ reviewBy: iso(NOW + DAY_MS) }))).toBe(endDay(businessDateOf(NOW + DAY_MS)));
    expect(effectiveExpiresAt(unit())).toBeNull();
  });
});

describe("reviewStatus", () => {
  it("names each state", () => {
    expect(reviewStatus(unit(), flag, false, NOW)).toBe("current");
    expect(reviewStatus(unit({ reviewBy: iso(NOW + 29 * DAY_MS) }), flag, false, NOW)).toBe("due_soon");
    expect(reviewStatus(unit({ expiresAt: iso(NOW + 10 * DAY_MS) }), flag, false, NOW)).toBe("due_soon");
    expect(reviewStatus(unit({ reviewBy: iso(NOW - DAY_MS) }), flag, false, NOW)).toBe("overdue");
    expect(reviewStatus(unit({ reviewBy: iso(NOW - DAY_MS) }), offline(14), false, NOW)).toBe("overdue");
    expect(reviewStatus(unit({ reviewBy: iso(NOW - 15 * DAY_MS) }), offline(14), false, NOW)).toBe("offline_review");
    expect(reviewStatus(unit({ expiresAt: iso(NOW - DAY_MS) }), flag, false, NOW)).toBe("offline_expired");
  });
});

describe("the fixed safety exemption", () => {
  const categoryMap = {
    safety: { scriptUnitId: "u_safety_crisis_en", routeTo: "Crisis" },
    appeal: { scriptUnitId: "u_handoff_appeal_en", taskUnitId: "u_task_appeal_intake_en", routeTo: "Appeals" },
    contact_request: { scriptUnitId: "u_contact_member_services_en", routeTo: "Member Services" },
  };
  const known = [
    { id: "u_safety_crisis_en", variantGroupId: "vg_safety" },
    { id: "u_safety_crisis_es", variantGroupId: "vg_safety" },
    { id: "u_task_appeal_intake_en", variantGroupId: "vg_appeal_task" },
    { id: "u_article", variantGroupId: "vg_article" },
  ];

  it("lists every script and task the policy routes to", () => {
    expect(policyUnitIds(categoryMap).sort()).toEqual(["u_contact_member_services_en", "u_handoff_appeal_en", "u_safety_crisis_en", "u_task_appeal_intake_en"]);
  });

  it("covers policy units and their language variants, and nothing else", () => {
    const exempt = reviewExemption(categoryMap, known);
    expect(exempt({ id: "u_safety_crisis_en", variantGroupId: "vg_safety" })).toBe(true);
    expect(exempt({ id: "u_safety_crisis_es", variantGroupId: "vg_safety" })).toBe(true);
    expect(exempt({ id: "u_contact_member_services_en", variantGroupId: "vg_contact" })).toBe(true);
    expect(exempt({ id: "u_article", variantGroupId: "vg_article" })).toBe(false);
  });
});
