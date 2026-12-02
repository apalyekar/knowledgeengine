import { noteSeen, refreshOwnerEnded } from "@/lib/visitors/seen";
import { can, type Action } from "./permissions";
import { getSessionSecret } from "./secret";
import { SESSION_COOKIE, readSession, type Session } from "./session";

export type { Session } from "./session";

export const SIGN_IN_AGAIN = "Please sign in again.";
export const NOT_ALLOWED = "Your role does not include this action.";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

/** Anything with a cookie jar shaped like NextRequest.cookies. */
export type CookieSource = { cookies: { get(name: string): { value: string } | undefined } };

/** Where a denial happened. Without a workspace id the denial cannot be written to a workspace audit log. */
export type DeniedContext = { wsId?: string };
type DeniedHook = (session: Session, action: Action, context?: DeniedContext) => void;

const noop: DeniedHook = () => {};
let onDenied: DeniedHook = noop;

/** Wiring point for the audit log, set by lib/governance/audit.ts. Pass undefined to restore the no op hook. */
export function setOnDenied(hook: DeniedHook | undefined): void {
  onDenied = hook ?? noop;
}

export function requireSession(req: CookieSource): Session {
  const session = readSession(req.cookies.get(SESSION_COOKIE)?.value, getSessionSecret());
  if (!session) throw new HttpError(401, SIGN_IN_AGAIN);
  noteSeen(session.vid);
  // readSession already refuses an owner session signed out on this instance; this learns of a sign out on another.
  if (session.owner) refreshOwnerEnded(session.vid);
  return session;
}

export function requireAction(session: Session, action: Action, context?: DeniedContext): void {
  if (can(session.role, action)) return;
  if (context) onDenied(session, action, context);
  else onDenied(session, action);
  throw new HttpError(403, NOT_ALLOWED);
}
