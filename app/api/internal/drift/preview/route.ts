import { NextResponse, type NextRequest } from "next/server";
import { clientAddress } from "@/lib/api/request";
import { errorResponse, readAccess } from "@/lib/api/routeGuards";
import { HttpError, requireAction } from "@/lib/auth/guard";
import { CHANNEL_COPY } from "@/lib/copy/channels";
import { DRIFT_COPY } from "@/lib/copy/drift";
import { GOVERNANCE_COPY } from "@/lib/copy/governance";
import { PREVIEWS_PER_MINUTE, previewDocumentChange } from "@/lib/drift/preview";
import { rateLimit } from "@/lib/workspace/rateLimit";
import { SHOWCASE_ID } from "@/lib/workspace/workspace";

/**
 * "Preview changes" (Author or Admin): the changed sections of a saved newer document version and the pieces
 * Compare and draft updates would flag. Read only, with no AI calls, so it also works in the shared showcase.
 */
export async function GET(req: NextRequest) {
  try {
    const { session, wsId } = await readAccess(req);
    // A denial is audited in the visitor's workspace; the shared showcase is never written to.
    requireAction(session, "simulateDrift", wsId === SHOWCASE_ID ? undefined : { wsId });
    const limit = rateLimit(`drift-preview:${clientAddress(req)}`, PREVIEWS_PER_MINUTE);
    if (!limit.ok) {
      return NextResponse.json({ error: CHANNEL_COPY.rateLimited }, { status: 429, headers: { "Retry-After": String(limit.retryAfterSec) } });
    }
    const sourceId = (req.nextUrl.searchParams.get("sourceId") ?? "").trim();
    if (!sourceId || sourceId.length > 200) throw new HttpError(400, GOVERNANCE_COPY.badRequest);
    const preview = await previewDocumentChange(wsId, session, sourceId);
    if (!preview) throw new HttpError(404, DRIFT_COPY.nothingToPreview);
    return NextResponse.json(preview, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return errorResponse(e);
  }
}
