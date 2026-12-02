import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { errorResponse, jsonBody, writeSession } from "@/lib/api/routeGuards";
import { FakeRuleSchema, MAX_FAKE_RULES, fakeScriptsEnabled, setFakeScript } from "@/lib/ai/fakeScript";
import { HttpError } from "@/lib/auth/guard";
import { GOVERNANCE_COPY } from "@/lib/copy/governance";
import { ws } from "@/lib/db/paths";
import { getStore } from "@/lib/db/store";
import type { Thresholds } from "@/lib/domain/schemas";
import { invalidateRetrievalCache } from "@/lib/retrieval/retrieve";

const Body = z.object({
  rules: z.array(FakeRuleSchema).max(MAX_FAKE_RULES),
  /** The fake ranker scores word overlap far below the live ranker, so tests lower the minimum (as unit tests do). */
  retrievalMin: z.number().min(0).max(1).optional(),
  /**
   * Simulates time passing for review and expiry dates: sets a unit's dates directly, past ones included, which
   * the editor refuses. Changes nothing else.
   */
  unitDates: z
    .array(z.object({ unitId: z.string().min(1).max(200), reviewBy: z.string().datetime().optional(), expiresAt: z.string().datetime().nullable().optional() }))
    .max(20)
    .optional(),
});

/**
 * Local end to end runs only: scripts the fake model's output for the caller's own workspace (and may move a
 * unit's review dates, to simulate time passing). Answers 404
 * unless the server runs with fake AI and the in memory store outside production, so it does not exist in a
 * deployed build. Needs a signed in session; the showcase is refused.
 */
export async function POST(req: NextRequest) {
  if (!fakeScriptsEnabled()) return new NextResponse(null, { status: 404 });
  try {
    const { wsId } = await writeSession(req);
    const parsed = Body.safeParse(await jsonBody(req));
    if (!parsed.success) throw new HttpError(400, GOVERNANCE_COPY.badRequest);
    setFakeScript(wsId, parsed.data.rules);
    if (parsed.data.retrievalMin !== undefined) {
      const path = ws(wsId).thresholds();
      const saved = (await getStore().get<Partial<Thresholds>>(path)) ?? {};
      await getStore().set(path, { ...saved, retrievalMin: parsed.data.retrievalMin });
      invalidateRetrievalCache(wsId);
    }
    for (const d of parsed.data.unitDates ?? []) {
      const path = ws(wsId).unit(d.unitId);
      if (!(await getStore().get(path))) throw new HttpError(404, GOVERNANCE_COPY.notFound);
      await getStore().update(path, {
        ...(d.reviewBy !== undefined ? { reviewBy: d.reviewBy } : {}),
        ...(d.expiresAt !== undefined ? { expiresAt: d.expiresAt } : {}),
      });
      invalidateRetrievalCache(wsId);
    }
    return NextResponse.json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}
