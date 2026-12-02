import { NextResponse, type NextRequest } from "next/server";
import { clientAddress } from "@/lib/api/request";
import { checkDemoPassword, getDemoPassword } from "@/lib/auth/demoPassword";
import { checkOwnerPassword, isOwnerUsername, ownerBinding, ownerSessionValid } from "@/lib/auth/owner";
import { OWNER_PERSONA, demoPersonaById, personaByUsername, type Persona } from "@/lib/auth/personas";
import { getSessionSecret } from "@/lib/auth/secret";
import { SESSION_COOKIE, SESSION_TTL_MS, readSession, signSession } from "@/lib/auth/session";
import { SESSION_ERRORS } from "@/lib/copy/shell";
import { WORKSPACE_COOKIE, WORKSPACE_HEADER, WORKSPACE_ID_PATTERN } from "@/lib/workspace/cookie";
import { peekRateLimit, rateLimit } from "@/lib/workspace/rateLimit";
import { OWNER_SIGN_IN_NAME, cleanTimeZone, newVisitorId, recordSignIn, recordSignOut, recordSwitch } from "@/lib/visitors/record";
import { markEnded } from "@/lib/visitors/revoked";
import { afterResponse } from "@/lib/visitors/seen";
import { summarizeUserAgent } from "@/lib/visitors/userAgent";

/** Failed sign ins allowed per address per minute before further tries are refused (owner request). */
export const FAILED_SIGN_INS_PER_MINUTE = 10;

const COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: "lax" as const,
  path: "/",
};

/** CSRF defence alongside SameSite Lax: a browser Origin header, when sent, must match this host. */
function sameOrigin(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true;
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

type Choice = { personaId?: string; username?: string; password?: string; timeZone?: string; json: boolean };

async function readChoice(req: NextRequest): Promise<Choice> {
  const type = req.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    const body: unknown = await req.json().catch(() => null);
    const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    return {
      personaId: typeof record.personaId === "string" ? record.personaId : undefined,
      username: typeof record.username === "string" ? record.username : undefined,
      password: typeof record.password === "string" ? record.password : undefined,
      timeZone: cleanTimeZone(record.tz),
      json: true,
    };
  }
  const form = await req.formData().catch(() => null);
  const personaId = form?.get("personaId");
  const username = form?.get("username");
  const password = form?.get("password");
  const tz = form?.get("tz");
  return {
    personaId: typeof personaId === "string" && personaId ? personaId : undefined,
    username: typeof username === "string" && username ? username : undefined,
    password: typeof password === "string" ? password : undefined,
    timeZone: cleanTimeZone(tz),
    json: false,
  };
}

function backToSignIn(error: string, headers: Record<string, string> = {}): NextResponse {
  return new NextResponse(null, { status: 303, headers: { Location: `/signin?error=${error}`, ...headers } });
}

/** The visitor's workspace as the proxy resolved it (the sign in route is proxied), else the cookie. */
function workspaceOf(req: NextRequest): string {
  const value = req.headers.get(WORKSPACE_HEADER) ?? req.cookies.get(WORKSPACE_COOKIE)?.value ?? "";
  return value === "showcase" || WORKSPACE_ID_PATTERN.test(value) ? value : "";
}

/** One line per refused sign in, for Cloud Logging. Never the username, the password or the address. */
function logFailure(reason: "credentials" | "rate_limited"): void {
  console.warn(JSON.stringify({ severity: "WARNING", message: "sign_in_refused", reason }));
}

/**
 * Dummy SSO: sign in as a demo persona, set the session cookie, and go to that persona's home. When DEMO_PASSWORD
 * is set, the shared demo password is checked together with the user, with one message for any mistake, so a
 * reply never tells whether a username exists. Someone already signed in may switch persona without it (the
 * tour's persona switch). Failed tries are limited per address.
 */
export async function POST(req: NextRequest) {
  const isJson = (req.headers.get("content-type") ?? "").includes("application/json");
  if (!sameOrigin(req)) {
    return isJson
      ? NextResponse.json({ error: SESSION_ERRORS.wrongOrigin }, { status: 403 })
      : backToSignIn("origin");
  }

  const limitKey = `signin:${clientAddress(req)}`;
  const limit = peekRateLimit(limitKey, FAILED_SIGN_INS_PER_MINUTE);
  if (!limit.ok) {
    logFailure("rate_limited");
    const retry = { "Retry-After": String(limit.retryAfterSec) };
    return isJson
      ? NextResponse.json({ error: SESSION_ERRORS.tooManyTries }, { status: 429, headers: retry })
      : backToSignIn("rate", retry);
  }

  const choice = await readChoice(req);
  const current = readSession(req.cookies.get(SESSION_COOKIE)?.value, getSessionSecret());

  const passwordRequired = getDemoPassword() !== null;

  // The owner sign in (lib/auth/owner.ts): the owner id typed as the username, with the owner password. A wrong
  // password gets exactly the reply an unknown username gets in the current mode, and counts toward the same limit,
  // so no reply tells whether the owner id was typed.
  if (!choice.personaId && isOwnerUsername(choice.username)) {
    const owner = OWNER_PERSONA;
    if (!checkOwnerPassword(choice.password)) {
      rateLimit(limitKey, FAILED_SIGN_INS_PER_MINUTE);
      if (passwordRequired) {
        logFailure("credentials");
        return choice.json
          ? NextResponse.json({ error: SESSION_ERRORS.badCredentials }, { status: 401 })
          : backToSignIn("credentials");
      }
      return choice.json ? NextResponse.json({ error: SESSION_ERRORS.unknownUser }, { status: 400 }) : backToSignIn("unknown");
    }
    return signIn(req, choice, owner, { owner: { since: Date.now() }, current });
  }

  let persona: Persona | undefined;
  // Demo personas only: the owner persona is reached through the owner sign in and nothing else.
  if (choice.personaId) persona = demoPersonaById(choice.personaId);
  else if (choice.username) persona = personaByUsername(choice.username);

  const signedIn = current !== null;
  // Checked whether or not the user exists, so both mistakes take the same path.
  const passwordOk = signedIn || checkDemoPassword(choice.password);

  if (passwordRequired && (!persona || !passwordOk)) {
    rateLimit(limitKey, FAILED_SIGN_INS_PER_MINUTE);
    logFailure("credentials");
    return choice.json
      ? NextResponse.json({ error: SESSION_ERRORS.badCredentials }, { status: 401 })
      : backToSignIn("credentials");
  }

  if (!persona) {
    rateLimit(limitKey, FAILED_SIGN_INS_PER_MINUTE);
    if (choice.json) {
      const message = choice.personaId || choice.username ? SESSION_ERRORS.unknownUser : SESSION_ERRORS.badRequest;
      return NextResponse.json({ error: message }, { status: 400 });
    }
    return backToSignIn("unknown");
  }

  // A persona switch while signed in (the tour) keeps the visitor record and, for a still valid owner session, the
  // owner flag with its original sign in time, so a switch never extends the owner session's absolute limit.
  const keepOwner = current !== null && ownerSessionValid(current, getSessionSecret());
  return signIn(req, choice, persona, { owner: keepOwner ? { since: current!.ownerSince! } : null, current, switching: true });
}

/**
 * Sets the session cookie and answers, then records the visit after the response (lib/visitors/record.ts), so
 * the visitor log never delays or fails a sign in. The address goes only to the location lookup.
 */
function signIn(
  req: NextRequest,
  choice: Choice,
  persona: Persona,
  opts: { owner: { since: number } | null; current: ReturnType<typeof readSession>; switching?: boolean },
): NextResponse {
  const secret = getSessionSecret();
  const previous = opts.current?.vid;
  const switching = opts.switching === true && previous !== undefined;
  const vid = switching ? previous : newVisitorId();
  const ownerKey = opts.owner ? ownerBinding(secret) : null;
  const isOwner = Boolean(opts.owner && ownerKey);
  const token = signSession(
    persona.id,
    secret,
    Date.now(),
    isOwner ? { vid, owner: true, ownerKey: ownerKey!, ownerSince: opts.owner!.since } : { vid },
  );
  const response = choice.json
    ? NextResponse.json({ home: persona.home })
    : new NextResponse(null, { status: 303, headers: { Location: persona.home } });
  response.cookies.set(SESSION_COOKIE, token, { ...COOKIE_OPTIONS, maxAge: SESSION_TTL_MS / 1000 });

  if (switching) {
    afterResponse(() => recordSwitch(vid, { personaId: persona.id, role: persona.role }));
  } else {
    // A new sign in over an existing one replaces its cookie, so the old record ends here.
    if (previous) {
      markEnded(previous);
      afterResponse(() => recordSignOut(previous));
    }
    const address = clientAddress(req);
    const visit = {
      signInName: isOwner ? OWNER_SIGN_IN_NAME : persona.username,
      personaId: persona.id,
      role: persona.role,
      owner: isOwner,
      wsId: workspaceOf(req),
      ...(choice.timeZone ? { timeZone: choice.timeZone } : {}),
      browser: summarizeUserAgent(req.headers.get("user-agent")),
    };
    afterResponse(() => recordSignIn(vid, visit, address, Date.now(), undefined, previous));
  }
  return response;
}

/** Sign out: clear the session cookie and note the end time in the visitor log. The workspace cookie is kept on purpose. */
export async function DELETE(req: NextRequest) {
  if (!sameOrigin(req)) return NextResponse.json({ error: SESSION_ERRORS.wrongOrigin }, { status: 403 });
  const vid = readSession(req.cookies.get(SESSION_COOKIE)?.value, getSessionSecret())?.vid;
  if (vid) {
    // Ends an owner session on the server at once on this instance, and through the record on the others.
    markEnded(vid);
    afterResponse(() => recordSignOut(vid));
  }
  const response = new NextResponse(null, { status: 204 });
  response.cookies.set(SESSION_COOKIE, "", { ...COOKIE_OPTIONS, maxAge: 0 });
  return response;
}
