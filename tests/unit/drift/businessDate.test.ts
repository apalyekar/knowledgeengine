import { addDays, businessDateOf, businessToday, endOfBusinessDay, formatBusinessDate, isCalendarDate, toCalendarDate } from "@/lib/settings/businessDate";
import { groupAutoOffline } from "@/lib/drift/serving";
import type { Unit } from "@/lib/domain/schemas";

describe("calendar dates in the business time zone (Central Time)", () => {
  it("ends a date at midnight Central Time, in winter and summer and on the daylight saving days", () => {
    expect(endOfBusinessDay("2027-01-15")).toBe("2027-01-16T05:59:59.999Z");
    expect(endOfBusinessDay("2027-07-15")).toBe("2027-07-16T04:59:59.999Z");
    // 2027-03-14: clocks go forward at 2 am, so the day ends on daylight time.
    expect(endOfBusinessDay("2027-03-14")).toBe("2027-03-15T04:59:59.999Z");
    // 2027-11-07: clocks go back at 2 am, so the day ends on standard time.
    expect(endOfBusinessDay("2027-11-07")).toBe("2027-11-08T05:59:59.999Z");
  });

  it("reads back the same calendar date it stored, and shows it without a time zone shift", () => {
    for (const d of ["2027-01-15", "2027-03-14", "2027-07-15", "2027-11-07", "2027-12-31"]) expect(businessDateOf(endOfBusinessDay(d))).toBe(d);
    expect(formatBusinessDate(endOfBusinessDay("2027-01-15"))).toBe("Jan 15, 2027");
  });

  it("knows today in Central Time when it is late evening in the Pacific", () => {
    // 11:30 pm Pacific on 1 December is 1:30 am Central on 2 December.
    expect(businessToday(Date.parse("2026-12-02T07:30:00.000Z"))).toBe("2026-12-02");
    // 4:30 pm Pacific on 1 December is 6:30 pm Central, still 1 December.
    expect(businessToday(Date.parse("2026-12-02T00:30:00.000Z"))).toBe("2026-12-01");
  });

  it("parses editor and API input", () => {
    expect(toCalendarDate("2027-01-15")).toBe("2027-01-15");
    expect(toCalendarDate("2027-01-16T03:00:00.000Z")).toBe("2027-01-15");
    expect(toCalendarDate("2027-02-30")).toBeNull();
    expect(toCalendarDate("soon")).toBeNull();
    expect(isCalendarDate("2027-13-01")).toBe(false);
    expect(addDays("2027-03-01", -1)).toBe("2027-02-28");
  });
});

describe("groupAutoOffline: a language group stops together", () => {
  const published = { version: 1 } as NonNullable<Unit["published"]>;
  const unit = (id: string, group: string, over: Partial<Unit> = {}) =>
    ({ id, variantGroupId: group, type: "article", reviewBy: "2099-01-01T00:00:00.000Z", expiresAt: null, published, ...over }) as Unit & { id: string };
  const rules = { graceDays: 0 as const, onOverdue: { article: "flag" as const, task: "flag" as const, script: "flag" as const } };

  it("stops every variant when one expires, and leaves other groups alone", () => {
    const units = [unit("a_en", "g1"), unit("a_es", "g1", { expiresAt: "2020-01-01T00:00:00.000Z" }), unit("b_en", "g2")];
    const out = groupAutoOffline(units, rules, () => false, Date.parse("2026-12-01T00:00:00.000Z"));
    expect([...out.entries()].sort()).toEqual([
      ["a_en", "expired"],
      ["a_es", "expired"],
    ]);
  });

  it("never stops an exempt group", () => {
    const units = [unit("s_en", "g1", { expiresAt: "2020-01-01T00:00:00.000Z" }), unit("s_es", "g1")];
    expect(groupAutoOffline(units, rules, () => true).size).toBe(0);
  });
});
