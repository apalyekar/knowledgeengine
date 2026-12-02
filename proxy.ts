import { NextResponse, type NextRequest } from "next/server";
import { ownerSessionValid } from "@/lib/auth/owner";
import { getSessionSecret } from "@/lib/auth/secret";
import { personaById } from "@/lib/auth/personas";
import { SESSION_COOKIE, readSession } from "@/lib/auth/session";
import { SESSION_ERRORS } from "@/lib/copy/shell";
import { canOpenPath } from "@/lib/nav";
import {
  WORKSPACE_COOKIE,
  WORKSPACE_COOKIE_MAX_AGE_SEC,
  WORKSPACE_HEADER,
  WORKSPACE_ID_PATTERN,
  newWorkspaceId,
} from "@/lib/workspace/cookie";

/**
 * Owner only screens. /platform/visitors has no route of its own: the proxy rewrites a valid owner session to the
 * internal path that serves it, and lets everyone else through untouched, so for them it is a real 404 with the
 * same status, headers and body as any unknown address (a rewrite for them would show its target in a response
 * header). The internal path itself is rewritten to an unknown path for non owners, and the screen checks sign
 * out itself.
 */
const OWNER_ONLY_PREFIX = "/platform/visitors";
export const OWNER_ONLY_INTERNAL = "/platform/owner-visitor-log";
const UNKNOWN_PATH = "/platform/__not_found__";

const under = (pathname: string, prefix: string) => pathname === prefix || pathname.startsWith(`${prefix}/`);

/** Signing in and out must work without a session. */
const PUBLIC_API = new Set(["/api/internal/session"]);

/**
 * Session and screen access check (Next 16 names middleware "proxy"). Requests without a valid
 * session go to sign in (pages) or get 401 JSON (internal APIs); a persona opening a screen its
 * role cannot use goes to its home. Route handlers still enforce actions with requireAction.
 */
export function proxy(req: NextRequest) {
  const existing = req.cookies.get(WORKSPACE_COOKIE)?.value;
  const valid = existing !== undefined && (existing === "showcase" || WORKSPACE_ID_PATTERN.test(existing));
  if (/^\/api\/v1(\/|$)/.test(req.nextUrl.pathname)) return publicApi(req, valid ? existing : undefined);
  const wsId = valid ? existing : newWorkspaceId();
  const response = decide(req, wsId);
  if (!valid) {
    response.cookies.set(WORKSPACE_COOKIE, wsId, {
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: "/",
      maxAge: WORKSPACE_COOKIE_MAX_AGE_SEC,
    });
  }
  return response;
}

/**
 * The proxy is the only workspace resolver: it drops any incoming x-ae-ws and sets its own value, so
 * server code can trust the header on every proxied route (see the matcher below).
 */
function proceed(req: NextRequest, wsId: string) {
  const headers = new Headers(req.headers);
  headers.delete(WORKSPACE_HEADER);
  headers.set(WORKSPACE_HEADER, wsId);
  return NextResponse.next({ request: { headers } });
}

/** A rewrite that sets the workspace header as proceed does. */
function rewriteTo(req: NextRequest, wsId: string, target: URL) {
  const headers = new Headers(req.headers);
  headers.delete(WORKSPACE_HEADER);
  headers.set(WORKSPACE_HEADER, wsId);
  return NextResponse.rewrite(target, { request: { headers } });
}

/**
 * The public API authenticates in its route handlers (an API key, or the session for the Try it form), so the
 * proxy never answers 401 or mints a workspace here. It only drops any client sent x-ae-ws and, for a valid
 * workspace cookie, sets its own. A key's workspace comes from the key's record and never from this header.
 */
function publicApi(req: NextRequest, wsId: string | undefined) {
  const headers = new Headers(req.headers);
  headers.delete(WORKSPACE_HEADER);
  if (wsId) headers.set(WORKSPACE_HEADER, wsId);
  return NextResponse.next({ request: { headers } });
}

function decide(req: NextRequest, wsId: string): NextResponse {
  const { pathname } = req.nextUrl;
  if (PUBLIC_API.has(pathname)) return proceed(req, wsId);

  const token = req.cookies.get(SESSION_COOKIE)?.value;
  const secret = getSessionSecret();
  const session = readSession(token, secret);
  if (session) {
    const owner = ownerSessionValid(session, secret);
    if (under(pathname, OWNER_ONLY_PREFIX) && owner) {
      const target = req.nextUrl.clone();
      target.pathname = OWNER_ONLY_INTERNAL + pathname.slice(OWNER_ONLY_PREFIX.length);
      return rewriteTo(req, wsId, target);
    }
    if (under(pathname, OWNER_ONLY_INTERNAL) && !owner) {
      const unknown = req.nextUrl.clone();
      unknown.pathname = UNKNOWN_PATH;
      return NextResponse.rewrite(unknown);
    }
    if (pathname.startsWith("/api/") || canOpenPath(session.role, pathname)) return proceed(req, wsId);
    // A screen this role cannot use: go to the persona's own home. Route handlers enforce actions themselves.
    const home = req.nextUrl.clone();
    home.pathname = personaById(session.personaId)?.home ?? "/signin";
    home.search = "";
    return NextResponse.redirect(home);
  }

  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ error: SESSION_ERRORS.signInAgain }, { status: 401 });
  }
  const url = req.nextUrl.clone();
  url.pathname = "/signin";
  url.search = token ? "?reason=expired" : "";
  const response = NextResponse.redirect(url);
  if (token) response.cookies.delete(SESSION_COOKIE);
  return response;
}

export const config = {
  matcher: ["/studio/:path*", "/advocate/:path*", "/platform/:path*", "/chat/:path*", "/api/internal/:path*", "/api/v1/:path*"],
};
