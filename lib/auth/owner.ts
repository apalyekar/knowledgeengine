import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { OWNER_PERSONA, personaByUsername } from "./personas";
import type { Session } from "./session";

/**
 * The owner sign in (owner decision 2026-12-01). The owner types their own id as the username and their own
 * password in the password field; on a match they get the owner persona (id "owner", every permission, see
 * lib/auth/permissions.ts) plus an owner flag in the signed session, which also opens the Visitors screen. Both values come only from the environment (Secret Manager in
 * production as OWNER_ID and OWNER_PASSWORD). When either is unset the owner path is off and nothing changes, so
 * production still starts without them. Neither value is ever stored, logged or shown.
 *
 * An owner session is bound to the credentials that issued it (an HMAC of both, keyed with the session secret)
 * and lasts at most OWNER_SESSION_MAX_MS from the owner sign in, across persona switches. Rotating OWNER_PASSWORD
 * or OWNER_ID therefore ends every owner session at once. Sign out ends it too (lib/visitors/revoked.ts).
 */

/** The persona an owner session uses: the owner's own, distinct from every demo persona. */
export const OWNER_PERSONA_ID = OWNER_PERSONA.id;

/** An owner session's absolute limit, counted from the owner sign in (8 hours, as SESSION_TTL_MS); switches never extend it. */
export const OWNER_SESSION_MAX_MS = 8 * 60 * 60 * 1000;

type OwnerCredentials = { id: string; password: string };

let warnedCollision = false;

function ownerCredentials(): OwnerCredentials | null {
  const id = process.env.OWNER_ID?.trim().toLowerCase();
  // A secret created with echo, or by a Windows tool, ends in a line break (\n or \r\n or a lone \r); those are
  // dropped, and the password is otherwise used exactly as given.
  const password = process.env.OWNER_PASSWORD?.replace(/[\r\n]+$/, "");
  if (!id || !password) return null;
  // An owner id equal to a demo username would shadow that demo user, so the owner path stays off instead.
  if (personaByUsername(id)) {
    if (!warnedCollision) {
      warnedCollision = true;
      console.warn(JSON.stringify({ severity: "WARNING", message: "owner_sign_in_off", reason: "owner id matches a demo username" }));
    }
    return null;
  }
  return { id, password };
}

/** Whether the owner path is configured. An owner flag in a session counts only while this is true. */
export function ownerSignInEnabled(): boolean {
  return ownerCredentials() !== null;
}

const digest = (value: string) => createHash("sha256").update(value, "utf8").digest();

/** Constant time comparison of SHA 256 digests, so neither time nor length tells anything about the real value. */
function same(submitted: string, expected: string): boolean {
  return timingSafeEqual(digest(submitted), digest(expected));
}

/**
 * Whether a typed username is the owner id (trimmed, case insensitive). False when the owner path is off. A
 * match says nothing to the visitor by itself: the password decides, with the same message as any other mistake.
 */
export function isOwnerUsername(username: string | undefined | null): boolean {
  const owner = ownerCredentials();
  if (!owner || typeof username !== "string") return false;
  return same(username.trim().toLowerCase(), owner.id);
}

/** Whether a submitted password is the owner password. False when the owner path is off or nothing was sent. */
export function checkOwnerPassword(submitted: string | undefined | null): boolean {
  const owner = ownerCredentials();
  if (!owner) return false;
  // Always compare, even for a missing value, so a missing and a wrong password take the same path.
  const ok = same(submitted ?? "", owner.password);
  return ok && typeof submitted === "string" && submitted.length > 0;
}

/**
 * The value an owner token carries to show which credentials issued it: an HMAC of both, keyed with the session
 * secret. It reveals nothing about either value. Null when the owner path is off.
 */
export function ownerBinding(secret: string): string | null {
  const owner = ownerCredentials();
  if (!owner || !secret) return null;
  return createHmac("sha256", secret)
    .update(`owner:${digest(owner.id).toString("hex")}:${digest(owner.password).toString("hex")}`)
    .digest("base64url");
}

/**
 * Whether a verified session is a live owner session, without the sign out check: the owner flag, issued by the
 * current owner credentials, within OWNER_SESSION_MAX_MS of the owner sign in. Cheap and synchronous, so the proxy
 * can use it; screens also check sign out (isOwnerSessionLive in lib/auth/page.ts).
 */
export function ownerSessionValid(
  session: Pick<Session, "owner" | "ownerKey" | "ownerSince"> | null | undefined,
  secret: string,
  now: number = Date.now(),
): boolean {
  if (!session || session.owner !== true || typeof session.ownerKey !== "string") return false;
  const since = session.ownerSince;
  if (typeof since !== "number" || !Number.isFinite(since) || since > now + 60_000 || now >= since + OWNER_SESSION_MAX_MS) return false;
  const expected = ownerBinding(secret);
  if (!expected) return false;
  const a = Buffer.from(session.ownerKey);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
