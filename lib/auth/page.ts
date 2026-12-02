import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { sessionEnded } from "@/lib/visitors/revoked";
import { OWNER_PERSONA } from "./personas";
import { noteSeen } from "@/lib/visitors/seen";
import { ownerSessionValid } from "./owner";
import { canAny, type Action } from "./permissions";
import { personaById, type Persona } from "./personas";
import { getSessionSecret } from "./secret";
import { SESSION_COOKIE, readSession, type Session } from "./session";

export type PageSession = Session & { persona: Persona };

/**
 * Reads the session cookie in a Server Component. Call it inside a Suspense boundary that belongs to
 * the component itself (a layout boundary does not cover a page under instant navigation).
 */
export async function getPageSession(): Promise<PageSession | null> {
  // Expiry compares against the current time, so this must run per request, never at prerender.
  await connection();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = readSession(token, getSessionSecret());
  if (!session) return null;
  const persona = personaById(session.personaId);
  if (!persona) return null;
  // The owner persona holds every permission, so a signed out owner session is no session at all.
  if (persona.id === OWNER_PERSONA.id && (!session.vid || (await sessionEnded(session.vid)))) return null;
  noteSeen(session.vid);
  return { ...session, persona };
}

/** Sends visitors without a valid session to sign in. */
export async function requirePageSession(): Promise<PageSession> {
  const session = await getPageSession();
  if (!session) redirect("/signin");
  return session;
}

/** Sends a persona whose role cannot use this screen back to its own home. */
export async function requirePageAccess(actions: readonly Action[]): Promise<PageSession> {
  const session = await requirePageSession();
  if (!canAny(session.role, actions)) redirect(session.persona.home);
  return session;
}

/**
 * Whether a session is a valid owner session (the signed owner flag, issued by the current owner credentials,
 * within the absolute limit), without the sign out check. Synchronous; isOwnerSessionLive adds sign out.
 */
export function isOwnerSession(
  session: Pick<Session, "owner" | "ownerKey" | "ownerSince"> | null | undefined,
  now: number = Date.now(),
): boolean {
  return ownerSessionValid(session, getSessionSecret(), now);
}

/** A valid owner session that was not signed out (lib/visitors/revoked.ts). Never throws. */
export async function isOwnerSessionLive(
  session: Pick<Session, "owner" | "ownerKey" | "ownerSince" | "vid"> | null | undefined,
  now: number = Date.now(),
): Promise<boolean> {
  if (!session?.vid || !isOwnerSession(session, now)) return false;
  return !(await sessionEnded(session.vid, now));
}

/**
 * Owner only screens (the Visitors log): anyone else, including the platform admin persona without the owner
 * flag, gets not found. The proxy already answers a real 404 for sessions without a valid owner flag; this also
 * covers an owner session that was signed out.
 */
export async function assertOwner(session: Pick<Session, "owner" | "ownerKey" | "ownerSince" | "vid"> | null | undefined): Promise<void> {
  if (!(await isOwnerSessionLive(session))) notFound();
}

/** Signed in owners only; everyone else gets not found. */
export async function requireOwnerPage(): Promise<PageSession> {
  const session = await requirePageSession();
  await assertOwner(session);
  return session;
}
