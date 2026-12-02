import { createHmac, timingSafeEqual } from "node:crypto";
import { endedLocally } from "@/lib/visitors/endedState";
import { ownerSessionValid } from "./owner";
import { OWNER_PERSONA, personaById, type Role } from "./personas";

export const SESSION_COOKIE = "ae_session";
export const SESSION_TTL_MS = 8 * 60 * 60 * 1000;

/**
 * `vid` is the visitor log record for this sign in (lib/visitors). `owner` is set only for the owner sign in
 * (lib/auth/owner.ts); it counts only while the owner path is configured (isOwnerSession in lib/auth/page.ts).
 */
export type Session = {
  personaId: string;
  role: Role;
  exp: number;
  vid?: string;
  owner?: boolean;
  /** Owner tokens only: which owner credentials issued the token (ownerBinding in lib/auth/owner.ts). */
  ownerKey?: string;
  /** Owner tokens only: when the owner signed in, kept across persona switches for the absolute limit. */
  ownerSince?: number;
};

/** Optional parts of a session token. The owner parts are written only together with `owner: true`. */
export type SessionExtras = { vid?: string; owner?: boolean; ownerKey?: string; ownerSince?: number };

/** A visitor record id: lowercase letters and digits only, so it is always a safe document id. */
export const VISITOR_ID_PATTERN = /^[a-z0-9]{16,64}$/;

function sign(payload: string, secret: string): Buffer {
  return createHmac("sha256", secret).update(payload).digest();
}

/**
 * Token format: base64url(JSON {personaId, exp, vid?, owner?, ok?, os?}) "." base64url(HMAC SHA 256 of the first
 * part). The owner parts (flag, credential binding `ok`, owner sign in time `os`) are written only for an owner
 * token, so ordinary tokens look exactly as before.
 */
export function signSession(personaId: string, secret: string, now: number = Date.now(), extras: SessionExtras = {}): string {
  if (!secret) throw new Error("A session secret is required.");
  const body: Record<string, unknown> = { personaId, exp: now + SESSION_TTL_MS };
  if (extras.vid && VISITOR_ID_PATTERN.test(extras.vid)) body.vid = extras.vid;
  if (extras.owner === true && extras.ownerKey && Number.isFinite(extras.ownerSince)) {
    body.owner = true;
    body.ok = extras.ownerKey;
    body.os = extras.ownerSince;
  }
  const payload = Buffer.from(JSON.stringify(body), "utf8").toString("base64url");
  return `${payload}.${sign(payload, secret).toString("base64url")}`;
}

/** Returns the session for a valid, unexpired token of a known persona, otherwise null. Never throws. */
export function readSession(token: string | undefined, secret: string, now: number = Date.now()): Session | null {
  if (!token || !secret) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payload, signature] = parts;
  if (!payload || !signature) return null;

  const expected = sign(payload, secret);
  const given = Buffer.from(signature, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;

  let data: unknown;
  try {
    data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!data || typeof data !== "object") return null;
  const { personaId, exp, vid, owner, ok, os } = data as Record<string, unknown>;
  if (typeof personaId !== "string" || typeof exp !== "number" || !Number.isFinite(exp)) return null;
  if (now >= exp) return null;

  const persona = personaById(personaId);
  if (!persona) return null;
  const session: Session = {
    personaId: persona.id,
    role: persona.role,
    exp,
    ...(typeof vid === "string" && VISITOR_ID_PATTERN.test(vid) ? { vid } : {}),
    ...(owner === true && typeof ok === "string" && typeof os === "number" && Number.isFinite(os)
      ? { owner: true, ownerKey: ok, ownerSince: os }
      : {}),
  };
  // The owner persona holds every permission, so its session is valid only while it is a valid owner session:
  // issued by the current owner credentials, within its absolute limit, with a record id, and not signed out on
  // this instance. Screens and the owner checks also consult the record (lib/visitors/revoked.ts).
  if (persona.id === OWNER_PERSONA.id && (!session.vid || !ownerSessionValid(session, secret, now) || endedLocally(session.vid))) {
    return null;
  }
  return session;
}
