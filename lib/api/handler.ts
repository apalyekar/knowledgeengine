import type { NextRequest, NextResponse } from "next/server";
import type { z } from "zod";
import { requireAction, type Session } from "@/lib/auth/guard";
import { getSessionSecret } from "@/lib/auth/secret";
import { SESSION_COOKIE, readSession } from "@/lib/auth/session";
import { API_ERRORS } from "@/lib/copy/api";
// Installs the denied hook so a refused session role is audited.
import "@/lib/governance/audit";
import { DEFAULT_CHANNELS, type ChannelConfig } from "@/lib/prompts/channel";
import { WORKSPACE_COOKIE, WORKSPACE_HEADER } from "@/lib/workspace/cookie";
import { getCurrentWorkspace } from "@/lib/workspace/current";
import { rateLimit } from "@/lib/workspace/rateLimit";
import { ApiError, apiJson, rateLimited, toApiError, zodMessage } from "./errors";
import { verifyKey, type ApiChannel, type VerifiedKey } from "./keys";
import { clientAddress, limitedJsonBody } from "./request";
import { sameOrigin } from "./routeGuards";

/** Spec 11: 10 calls a minute per API key, 60 requests a minute per address, 30 answers a minute per workspace. */
export const PER_KEY_MINUTE = 10;
export const PER_ADDRESS_MINUTE = 60;
export const PER_WORKSPACE_ANSWERS_MINUTE = 30;

/** Who is calling: an API key (bound to its workspace and channel), or a signed in persona from this site. */
export type ApiCaller =
  | { kind: "key"; wsId: string; key: VerifiedKey; showcase: false }
  | { kind: "session"; wsId: string; session: Session; showcase: boolean };

export type ApiContext<B, P> = {
  req: NextRequest;
  caller: ApiCaller;
  wsId: string;
  body: B;
  params: P;
};

type Options<S extends z.ZodType | undefined> = { body?: S };
type Handler<B, P> = (ctx: ApiContext<B, P>) => Promise<NextResponse | object>;
type RouteContext<P> = { params: Promise<P> };

/**
 * Wraps a /api/v1 route: the per address limit, authentication (a Bearer key, else the session cookie from this
 * site only), the per key limit, a body of at most 128 KB checked with the route's Zod schema, and error mapping
 * per spec 7.14 (400, 401, 403, 404, 413, 429 with Retry-After, 503 with Retry-After). With a key the workspace
 * comes from the key's record only; with a session it comes from the proxy, which drops any client sent value.
 */
export function withApi<S extends z.ZodType | undefined, P = Record<string, never>>(
  options: Options<S>,
  handler: Handler<S extends z.ZodType ? z.infer<S> : undefined, P>,
) {
  return async (req: NextRequest, route: RouteContext<P>): Promise<NextResponse> => {
    try {
      const address = rateLimit(`addr:${clientAddress(req)}`, PER_ADDRESS_MINUTE);
      if (!address.ok) throw rateLimited(address.retryAfterSec);

      const caller = await authenticate(req);
      if (caller.kind === "key") {
        const perKey = rateLimit(`key:${caller.key.id}`, PER_KEY_MINUTE);
        if (!perKey.ok) throw rateLimited(perKey.retryAfterSec);
      }

      let body: unknown = undefined;
      if (options.body) {
        const raw = await limitedJsonBody(req);
        const parsed = options.body.safeParse(raw);
        if (!parsed.success) throw new ApiError(400, zodMessage(parsed.error), "invalid_request");
        body = parsed.data;
      }
      const params = (await route.params) ?? ({} as P);
      const result = await handler({ req, caller, wsId: caller.wsId, body: body as never, params });
      return result instanceof Response ? (result as NextResponse) : apiJson(result);
    } catch (e) {
      return toApiError(e);
    }
  };
}

async function authenticate(req: NextRequest): Promise<ApiCaller> {
  const authorization = req.headers.get("authorization");
  if (authorization !== null) {
    // An Authorization header always means key authentication; a bad key never falls back to the session.
    if (!/^Bearer\s+\S+\s*$/i.test(authorization)) throw new ApiError(401, API_ERRORS.badAuthorization, "unauthorized");
    const key = await verifyKey(authorization);
    if (!key) throw new ApiError(401, API_ERRORS.badKey, "unauthorized");
    return { kind: "key", wsId: key.wsId, key, showcase: false };
  }
  const session = readSession(req.cookies.get(SESSION_COOKIE)?.value, getSessionSecret());
  if (!session) throw new ApiError(401, API_ERRORS.missingKey, "unauthorized");
  // Session access is for the Try it form on this site: a cross site request is refused (CSRF defence).
  if (!sameOrigin(req)) throw new ApiError(403, API_ERRORS.wrongOrigin, "forbidden");
  // Defence in depth: the proxy sets x-ae-ws from the ae_ws cookie (or drops it). A header that does not match the
  // cookie did not come from the proxy, so it is never trusted.
  const headerWs = req.headers.get(WORKSPACE_HEADER);
  if (headerWs !== null && headerWs !== req.cookies.get(WORKSPACE_COOKIE)?.value) {
    throw new ApiError(401, API_ERRORS.noWorkspace, "unauthorized");
  }
  let resolved: { wsId: string; showcase: boolean };
  try {
    resolved = await getCurrentWorkspace();
  } catch {
    throw new ApiError(401, API_ERRORS.noWorkspace, "unauthorized");
  }
  return { kind: "session", wsId: resolved.wsId, session, showcase: resolved.showcase };
}

/**
 * The channel a request answers for. A key answers for its own channel only; a `channel` in the body must match
 * it. A session answers for the persona's channel; only the Platform Admin, who may use every channel, chooses.
 * Other roles get an audited 403.
 */
export function resolveChannel(caller: ApiCaller, requested: ApiChannel | undefined): ApiChannel {
  if (caller.kind === "key") {
    if (requested && requested !== caller.key.channel) {
      throw new ApiError(403, API_ERRORS.channelNotAllowed(requested), "forbidden");
    }
    return caller.key.channel;
  }
  const { session } = caller;
  const audit = caller.showcase ? undefined : { wsId: caller.wsId };
  if (session.role === "admin" || session.role === "owner") return requested ?? "advocate";
  if (session.role === "advocate" || session.role === "member") {
    const own: ApiChannel = session.role;
    if (requested && requested !== own) throw new ApiError(403, API_ERRORS.channelNotAllowed(requested), "forbidden");
    requireAction(session, own === "member" ? "askMember" : "askAdvocate", audit);
    return own;
  }
  try {
    requireAction(session, "askAdvocate", audit);
  } catch {
    throw new ApiError(403, API_ERRORS.roleNotAllowed, "forbidden");
  }
  throw new ApiError(403, API_ERRORS.roleNotAllowed, "forbidden");
}

/** The channel config for a request: the key's (or the channel default), narrowed (never widened) by the caller's options. */
export function channelConfigFor(
  caller: ApiCaller,
  channel: ApiChannel,
  options: { includeScripts?: boolean; includeTask?: boolean; maxWords?: number } = {},
): ChannelConfig {
  const base = caller.kind === "key" ? caller.key.channelConfig : DEFAULT_CHANNELS[channel];
  // Narrow only: fewer words, and scripts or tasks only where the channel already allows them. The reading level
  // always comes from the channel; a request cannot change it.
  const config: ChannelConfig = {
    channel,
    maxWords: Math.min(base.maxWords, options.maxWords ?? base.maxWords),
    includeScripts: base.includeScripts && options.includeScripts !== false,
    includeTask: base.includeTask && options.includeTask !== false,
  };
  if (base.readingLevel) config.readingLevel = base.readingLevel;
  return config;
}

/** Whether the caller may read traces: an admin key, or a Platform Admin session (spec 7.14, 6.1). */
export function requireTraceAccess(caller: ApiCaller): void {
  if (caller.kind === "key") {
    if (caller.key.access !== "admin" || caller.key.channel !== "advocate") {
      throw new ApiError(403, API_ERRORS.tracesAdminOnly, "forbidden");
    }
    return;
  }
  try {
    requireAction(caller.session, "viewPlatform", caller.showcase ? undefined : { wsId: caller.wsId });
  } catch {
    throw new ApiError(403, API_ERRORS.tracesAdminOnly, "forbidden");
  }
}

/** The 30 answers a minute per workspace limit, shared with the app's own channels. */
export function limitAnswers(wsId: string): void {
  const limit = rateLimit(`answer:${wsId}`, PER_WORKSPACE_ANSWERS_MINUTE);
  if (!limit.ok) throw rateLimited(limit.retryAfterSec);
}
