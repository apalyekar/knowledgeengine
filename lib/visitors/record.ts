import "server-only";
import { randomBytes } from "node:crypto";
import { visitorSessionPath } from "@/lib/db/paths";
import { getStore, type Store } from "@/lib/db/store";
import type { Role } from "@/lib/auth/personas";
import { SESSION_TTL_MS } from "@/lib/auth/session";
import { locate, type Location } from "./locate";
import { markSeen } from "./seen";

/**
 * The owner only visitor log: one record per sign in, kept 30 days. What is stored is listed in VisitorSession.
 * Not stored, on purpose: the address (used once for the location lookup), the full user agent, the owner id and
 * any password. Every write here is best effort and runs after the response: a failure is swallowed and never
 * delays or fails a sign in, a page or a sign out.
 */

/** How long a record is kept. Firestore deletes it after `expireAt` (TTL policy), and reads skip it before then. */
export const VISITOR_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/** The sign in name recorded for the owner, instead of the owner id. */
export const OWNER_SIGN_IN_NAME = "Owner";

export type VisitorSession = {
  /** The username typed or the persona chosen (always a demo username), or OWNER_SIGN_IN_NAME. */
  signInName: string;
  personaId: string;
  role: Role;
  owner: boolean;
  /** The visitor's workspace at sign in. */
  wsId: string;
  startedAt: string;
  lastSeenAt: string;
  /** When the session cookie stops working (8 hours after sign in or after the last persona switch). */
  sessionExpiresAt: string;
  /** Set on sign out. */
  endedAt?: string;
  /** IANA time zone sent by the sign in form, when valid. */
  timeZone?: string;
  city?: string;
  region?: string;
  country?: string;
  /** For example "Chrome on Windows, desktop". */
  browser: string;
  /** startedAt plus 30 days, a Date so Firestore stores a timestamp for the TTL policy. */
  expireAt: Date;
};

export type NewVisit = {
  signInName: string;
  personaId: string;
  role: Role;
  owner: boolean;
  wsId: string;
  timeZone?: string;
  browser: string;
};

/** A new record id: 24 lowercase hex characters, matching VISITOR_ID_PATTERN. */
export function newVisitorId(): string {
  return randomBytes(12).toString("hex");
}

/** IANA style zone names such as "Europe/London", "America/Argentina/Buenos_Aires", "UTC" or "Etc/GMT+5". */
const TIME_ZONE = /^(?:UTC|GMT|[A-Z][A-Za-z_]{1,30}(?:\/[A-Za-z0-9_+-]{1,30}){1,2})$/;

/** A time zone from the sign in form, or undefined when it is missing, malformed or unknown to this server. */
export function cleanTimeZone(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const tz = value.trim();
  if (tz.length > 64 || !TIME_ZONE.test(tz)) return undefined;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return undefined;
  }
}

/**
 * A sign in that replaces a signed in session (its previous record id comes from the signed session cookie, so a
 * visitor cannot choose it) reuses that session's lookup when it is less than LOOKUP_REUSE_MS old, instead of
 * calling the service again. Never keyed by workspace, which is shared (the showcase) or set by the browser.
 * Remembered per instance (bounded) with the time of the original lookup, so a chain of sign ins never stretches
 * the window; on another instance the previous record's location is read instead. Anything else looks up afresh.
 */
export const LOOKUP_REUSE_MS = 10 * 60 * 1000;
const MAX_REUSED = 2000;
const recentLookups = new Map<string, { at: number; location: Location | null }>();

function remember(id: string, entry: { at: number; location: Location | null }): void {
  if (recentLookups.size >= MAX_REUSED) recentLookups.clear();
  recentLookups.set(id, entry);
}

async function reusedLocation(previousVid: string, now: number, store: Store): Promise<{ at: number; location: Location | null } | null> {
  const recent = recentLookups.get(previousVid);
  if (recent) return now - recent.at < LOOKUP_REUSE_MS ? recent : null;
  const prev = await store.get<VisitorSession>(visitorSessionPath(previousVid)).catch(() => null);
  const started = prev ? Date.parse(prev.startedAt) : Number.NaN;
  if (!prev || !(now - started < LOOKUP_REUSE_MS) || !(prev.city || prev.region || prev.country)) return null;
  const location: Location = {
    ...(prev.city ? { city: prev.city } : {}),
    ...(prev.region ? { region: prev.region } : {}),
    ...(prev.country ? { country: prev.country } : {}),
  };
  return { at: started, location };
}

async function locationFor(id: string, previousVid: string | undefined, address: string, now: number, store: Store): Promise<Location | null> {
  const reused = previousVid ? await reusedLocation(previousVid, now, store) : null;
  if (reused) {
    remember(id, reused);
    return reused.location;
  }
  const location = await locate(address).catch(() => null);
  remember(id, { at: now, location });
  return location;
}

/** Test helper. */
export function resetLookupReuse(): void {
  recentLookups.clear();
}

function warn(message: string): void {
  // No ids, names or addresses: just that a best effort write did not happen.
  console.warn(JSON.stringify({ severity: "WARNING", message }));
}

/**
 * Writes the record for a new sign in, then looks up its approximate location and adds it. Resolves when done;
 * never rejects. The address is used only for the lookup and is not kept anywhere.
 */
export async function recordSignIn(
  id: string,
  visit: NewVisit,
  address: string,
  now: number = Date.now(),
  store: Store = getStore(),
  /** The record id of the signed in session this sign in replaces, from the signed cookie (never stored). */
  previousVid?: string,
): Promise<void> {
  const path = visitorSessionPath(id);
  const at = new Date(now).toISOString();
  const record: VisitorSession = {
    signInName: visit.signInName,
    personaId: visit.personaId,
    role: visit.role,
    owner: visit.owner,
    wsId: visit.wsId,
    startedAt: at,
    lastSeenAt: at,
    sessionExpiresAt: new Date(now + SESSION_TTL_MS).toISOString(),
    ...(visit.timeZone ? { timeZone: visit.timeZone } : {}),
    browser: visit.browser,
    expireAt: new Date(now + VISITOR_RETENTION_MS),
  };
  markSeen(id, now);
  try {
    await store.set(path, record);
  } catch {
    warn("visitor_log_write_failed");
    return;
  }
  const location = await locationFor(id, previousVid, address, now, store);
  if (!location) return;
  const patch = Object.fromEntries(Object.entries(location).filter(([, v]) => typeof v === "string" && v));
  if (Object.keys(patch).length === 0) return;
  await store.update(path, patch).catch(() => warn("visitor_log_write_failed"));
}

/** A persona switch keeps the same record: the current persona and the new cookie expiry. Never rejects. */
export async function recordSwitch(
  id: string,
  persona: { personaId: string; role: Role },
  now: number = Date.now(),
  store: Store = getStore(),
): Promise<void> {
  markSeen(id, now);
  const at = new Date(now).toISOString();
  await store
    .update(visitorSessionPath(id), {
      personaId: persona.personaId,
      role: persona.role,
      lastSeenAt: at,
      sessionExpiresAt: new Date(now + SESSION_TTL_MS).toISOString(),
    })
    .catch(() => undefined);
}

/** Sign out: the end time. Never rejects. */
export async function recordSignOut(id: string, now: number = Date.now(), store: Store = getStore()): Promise<void> {
  const at = new Date(now).toISOString();
  await store.update(visitorSessionPath(id), { endedAt: at, lastSeenAt: at }).catch(() => undefined);
}

/** Last seen, from an authenticated request (already throttled by the caller). Never rejects. */
export async function recordSeen(id: string, now: number = Date.now(), store: Store = getStore()): Promise<void> {
  await store.update(visitorSessionPath(id), { lastSeenAt: new Date(now).toISOString() }).catch(() => undefined);
}
