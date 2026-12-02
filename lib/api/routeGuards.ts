import { NextResponse, type NextRequest } from "next/server";
import { UpstreamError } from "@/lib/ai/errors";
import { HttpError, requireAction, requireSession, type Session } from "@/lib/auth/guard";
import type { Action } from "@/lib/auth/permissions";
import { GOVERNANCE_COPY } from "@/lib/copy/governance";
import { INGEST_COPY } from "@/lib/copy/ingest";
// Installs the denied hook so every route role check is audited.
import "@/lib/governance/audit";
import { getCurrentWorkspace } from "@/lib/workspace/current";
import { AiCapError } from "@/lib/workspace/usage";

/** CSRF defence alongside SameSite Lax: a browser Origin header, when sent, must match this host. */
export function sameOrigin(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true;
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export const WRONG_ORIGIN = "This request came from another site.";

/**
 * Common checks for a route that changes data: same origin, a valid session that may take the action,
 * and a workspace that is not the read only showcase. Throws HttpError.
 */
export async function writeAccess(req: NextRequest, action: Action): Promise<{ session: Session; wsId: string }> {
  if (!sameOrigin(req)) throw new HttpError(403, WRONG_ORIGIN);
  const session = requireSession(req);
  const { wsId, showcase } = await getCurrentWorkspace();
  // A denial is audited in the visitor's workspace; the shared showcase is never written to.
  requireAction(session, action, showcase ? undefined : { wsId });
  if (showcase) throw new HttpError(403, INGEST_COPY.showcase);
  return { session, wsId };
}

/**
 * Same checks as writeAccess without the role check, for routes whose required permission depends on the
 * target (a review stage, a script merge). The governance function then checks the role and audits a denial.
 */
export async function writeSession(req: NextRequest): Promise<{ session: Session; wsId: string }> {
  if (!sameOrigin(req)) throw new HttpError(403, WRONG_ORIGIN);
  const session = requireSession(req);
  const { wsId, showcase } = await getCurrentWorkspace();
  if (showcase) throw new HttpError(403, INGEST_COPY.showcase);
  return { session, wsId };
}

/** Parses a JSON object body. Anything else is a 400. */
export async function jsonBody(req: NextRequest): Promise<Record<string, unknown>> {
  const body: unknown = await req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, GOVERNANCE_COPY.badRequest);
  return body as Record<string, unknown>;
}

/** Same checks for a route that only reads. */
export async function readAccess(req: NextRequest): Promise<{ session: Session; wsId: string }> {
  const session = requireSession(req);
  const { wsId } = await getCurrentWorkspace();
  return { session, wsId };
}

export function errorResponse(e: unknown): NextResponse {
  if (e instanceof HttpError) return NextResponse.json({ error: e.message }, { status: e.status });
  if (e instanceof AiCapError) return NextResponse.json({ error: INGEST_COPY.paused }, { status: 429 });
  if (e instanceof UpstreamError) return NextResponse.json({ error: INGEST_COPY.upstream }, { status: 503 });
  console.error("Request failed", e instanceof Error ? e.name : "error");
  return NextResponse.json({ error: INGEST_COPY.failed }, { status: 500 });
}

/**
 * Streams newline delimited JSON. `work` runs while the response is open, so all processing happens during
 * the request. The stream closes when `work` ends, and a failure after the first byte is written as an
 * error line.
 */
export function ndjsonResponse(work: (emit: (value: unknown) => void) => Promise<void>): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      const emit = (value: unknown) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(value)}\n`));
        } catch {
          open = false;
        }
      };
      try {
        await work(emit);
      } catch (e) {
        console.error("Stream failed", e instanceof Error ? e.name : "error");
        emit({ error: INGEST_COPY.failed });
      } finally {
        if (open) controller.close();
      }
    },
  });
  return new Response(stream, {
    headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" },
  });
}
