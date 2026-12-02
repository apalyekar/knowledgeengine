/**
 * Review and expiry dates are calendar dates in one fixed business time zone (decision log 2026-12-01): a date
 * applies until the end of that day in Central Time, wherever the person entering or reading it is. Stored as the
 * instant the day ends, shown as the date in that zone. No store access, so client components can use it.
 */
export const BUSINESS_TIME_ZONE = "America/Chicago";

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const ymd = new Intl.DateTimeFormat("en-CA", { timeZone: BUSINESS_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });
const display = new Intl.DateTimeFormat("en-US", { timeZone: BUSINESS_TIME_ZONE, year: "numeric", month: "short", day: "numeric" });
const parts = new Intl.DateTimeFormat("en-US", {
  timeZone: BUSINESS_TIME_ZONE,
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

/** The zone's offset from UTC at an instant, in ms (negative west of Greenwich). */
function offsetAt(ms: number): number {
  const p = Object.fromEntries(parts.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** Whether a string is a real calendar date written YYYY-MM-DD. */
export function isCalendarDate(s: string): boolean {
  if (!DATE_ONLY.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

/** The calendar date (YYYY-MM-DD) of an instant in the business time zone. */
export function businessDateOf(iso: string | number | Date): string {
  return ymd.format(new Date(iso));
}

/** Today's date in the business time zone. */
export const businessToday = (now: number = Date.now()): string => businessDateOf(now);

/** The last millisecond of a calendar date in the business time zone, as an ISO instant. */
export function endOfBusinessDay(date: string): string {
  if (!isCalendarDate(date)) throw new Error("Not a calendar date");
  const [y, m, d] = date.split("-").map(Number);
  const wall = Date.UTC(y, m - 1, d, 23, 59, 59, 999);
  // The offset at the end of the day; a second pass settles a day on which daylight saving time changes.
  let t = wall - offsetAt(wall);
  t = wall - offsetAt(t);
  return new Date(t).toISOString();
}

/** A calendar date some days after another. */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/**
 * Reads a date from the editor or the API: a calendar date as is, or an instant taken as its date in the
 * business time zone. Null when it is neither.
 */
export function toCalendarDate(input: string): string | null {
  const s = input.trim();
  if (DATE_ONLY.test(s)) return isCalendarDate(s) ? s : null;
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : businessDateOf(t);
}

/** A stored date as people read it: "Jan 15, 2027", the date in the business time zone. */
export function formatBusinessDate(iso: string): string {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? "" : display.format(new Date(t));
}
