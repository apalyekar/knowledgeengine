import { SESSION_TTL_MS } from "@/lib/auth/session";

/** A time in a given IANA time zone, for example "Dec 1, 2026, 3:04 PM". Empty when the time or zone is unusable. */
export function timeInZone(iso: string, timeZone: string | undefined): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time) || !timeZone) return "";
  try {
    return new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZone,
    }).format(new Date(time));
  } catch {
    return "";
  }
}

export type VisitorStatus = "signedOut" | "active" | "expired";

/** Signed out when an end time is recorded, else active until the session cookie's expiry, else expired. */
export function visitorStatus(record: { endedAt?: string; sessionExpiresAt?: string; startedAt: string }, now: number): VisitorStatus {
  if (record.endedAt) return "signedOut";
  const expires = Date.parse(record.sessionExpiresAt ?? "");
  const until = Number.isNaN(expires) ? Date.parse(record.startedAt) + SESSION_TTL_MS : expires;
  return now < until ? "active" : "expired";
}

/** The first characters of a workspace id, enough to tell workspaces apart on screen. */
export const shortWorkspace = (wsId: string) => (wsId ? wsId.slice(0, 8) : "");
