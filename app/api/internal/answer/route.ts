import { NextResponse, type NextRequest } from "next/server";
import { clientAddress, limitedJsonBody } from "@/lib/api/request";
import { WRONG_ORIGIN, errorResponse, sameOrigin } from "@/lib/api/routeGuards";
import { answer, type AnswerRequest } from "@/lib/answer/answer";
import { toMemberAnswer } from "@/lib/answer/channelView";
import { HttpError, requireAction, requireSession } from "@/lib/auth/guard";
import { CHANNEL_COPY } from "@/lib/copy/channels";
import { GOVERNANCE_COPY } from "@/lib/copy/governance";
import { DEFAULT_CHANNELS } from "@/lib/prompts/channel";
import { DEFAULT_ANSWER_DISPLAY } from "@/lib/settings/displayRules";
import { getAnswerDisplay } from "@/lib/settings/displaySettings";
import { getCurrentWorkspace } from "@/lib/workspace/current";
import { rateLimit } from "@/lib/workspace/rateLimit";

/** The answer's own deadline is 50 seconds (ANSWER_DEADLINE_MS); the platform may run the request for 60. */
export const maxDuration = 60;

/** Spec 11: 30 answer requests per minute per workspace and 60 requests per minute per address. */
const PER_WORKSPACE_MINUTE = 30;
const PER_ADDRESS_MINUTE = 60;

type Channel = "advocate" | "member";

/** The channel comes from the persona; only the Admin, who may use both, chooses it. */
function channelFor(role: string, requested: unknown): Channel | null {
  if (role === "advocate") return "advocate";
  if (role === "member") return "member";
  if (role === "admin" || role === "owner") return requested === "member" ? "member" : "advocate";
  return null;
}

/**
 * The app's own channels ask questions here with the session cookie (spec 7.14). Advocates get the full
 * response; the member chat gets the member view only (no unit ids, tiers, trace ids or tasks). Asking works
 * in the shared showcase too: it writes traces and usage counters, and rate limits and daily caps apply
 * (spec 7.3). A daily cap answers 429 and an upstream failure 503, each with calm copy and never a made up answer.
 */
export async function POST(req: NextRequest) {
  try {
    if (!sameOrigin(req)) throw new HttpError(403, WRONG_ORIGIN);
    const session = requireSession(req);
    const { wsId, showcase } = await getCurrentWorkspace();
    const body = await limitedJsonBody(req);
    const channel = channelFor(session.role, body.channel);
    // A denial is audited in the visitor's workspace; the shared showcase is never written to by a denial.
    requireAction(session, channel === "member" ? "askMember" : "askAdvocate", showcase ? undefined : { wsId });
    if (!channel) throw new HttpError(403, GOVERNANCE_COPY.notAllowed);
    if (typeof body.question !== "string") throw new HttpError(400, GOVERNANCE_COPY.badRequest);

    for (const key of [`answer:${wsId}`, `addr:${clientAddress(req)}`]) {
      const limit = rateLimit(key, key.startsWith("answer:") ? PER_WORKSPACE_MINUTE : PER_ADDRESS_MINUTE);
      if (!limit.ok) {
        return NextResponse.json({ error: CHANNEL_COPY.rateLimited }, { status: 429, headers: { "Retry-After": String(limit.retryAfterSec) } });
      }
    }

    const request: AnswerRequest = {
      question: body.question,
      channel,
      language: "auto",
      ...(Array.isArray(body.history) ? { history: body.history as AnswerRequest["history"] } : {}),
    };
    // Read alongside the answer and best effort: a failed read shows sources (the default) and never fails or
    // delays the reply, so a crisis or handoff script always reaches the member.
    const display =
      channel === "member" ? getAnswerDisplay(wsId).catch(() => DEFAULT_ANSWER_DISPLAY) : Promise.resolve(DEFAULT_ANSWER_DISPLAY);
    const result = await answer(request, { wsId, personaId: session.personaId, channelConfig: DEFAULT_CHANNELS[channel], offerSuggestions: true });
    const status = result.error === "ai_cap" ? 429 : result.error ? 503 : 200;
    const payload = channel === "member" ? toMemberAnswer(result, { showSources: (await display).showMemberSources }) : result;
    return NextResponse.json(payload, { status, headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return errorResponse(e);
  }
}
