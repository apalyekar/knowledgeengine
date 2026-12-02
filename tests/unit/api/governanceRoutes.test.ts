import { NextRequest } from "next/server";
import { SESSION_COOKIE, signSession } from "@/lib/auth/session";
import { INGEST_COPY } from "@/lib/copy/ingest";
import type { Unit } from "@/lib/domain/schemas";
import { auditLog, flag, getUnit, setup, unit } from "../governance/helpers";

const current = vi.hoisted(() => ({ wsId: "", showcase: false }));
vi.mock("@/lib/workspace/current", () => ({
  getCurrentWorkspace: async () => ({ wsId: current.wsId, created: false, showcase: current.showcase }),
}));

import { POST as submit } from "@/app/api/internal/units/[id]/submit/route";
import { POST as review } from "@/app/api/internal/units/[id]/review/route";
import { POST as publish } from "@/app/api/internal/units/[id]/publish/route";
import { POST as edit } from "@/app/api/internal/units/[id]/edit/route";
import { POST as merge } from "@/app/api/internal/merge/route";
import { POST as resolve } from "@/app/api/internal/conflicts/resolve/route";

const SECRET = "governance route secret";

function req(personaId: string, body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/internal/x", {
    method: "POST",
    headers: { cookie: `${SESSION_COOKIE}=${signSession(personaId, SECRET)}`, host: "localhost", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.stubEnv("SESSION_SECRET", SECRET);
  current.showcase = false;
});
afterEach(() => vi.unstubAllEnvs());

describe("governance routes", () => {
  it("walks an article from submit to publish and returns the unit each time", async () => {
    current.wsId = await setup({ a1: unit() });
    let res = await submit(req("priya", {}), ctx("a1"));
    expect(res.status).toBe(200);
    expect(((await res.json()) as Unit).status).toBe("in_review");
    res = await review(req("marcus", { decision: "approved" }), ctx("a1"));
    expect(((await res.json()) as Unit).status).toBe("approved");
    res = await publish(req("marcus", {}), ctx("a1"));
    expect(res.status).toBe(200);
    expect(((await res.json()) as Unit).servingState).toBe("live");
    res = await edit(req("priya", { title: "Copays explained" }), ctx("a1"));
    expect(((await res.json()) as Unit)).toMatchObject({ status: "draft", version: 2 });
    const actions = (await auditLog(current.wsId)).map((e) => e.action);
    expect(actions).toEqual(expect.arrayContaining(["unit_submitted", "review_approved", "unit_published", "unit_edited"]));
  });

  it("returns 403 and audits when the author approves their own unit through the API", async () => {
    current.wsId = await setup({ a1: unit() });
    await submit(req("priya", {}), ctx("a1"));
    const res = await review(req("priya", { decision: "approved" }), ctx("a1"));
    expect(res.status).toBe(403);
    expect((await auditLog(current.wsId)).some((e) => e.action === "denied" && e.actorId === "priya")).toBe(true);
  });

  it("returns 403 and audits when a role check fails at the route", async () => {
    current.wsId = await setup({ a1: unit() });
    const res = await publish(req("sam", {}), ctx("a1"));
    expect(res.status).toBe(403);
    await vi.waitFor(async () => {
      expect((await auditLog(current.wsId)).some((e) => e.action === "denied" && e.actorId === "sam")).toBe(true);
    });
  });

  it("refuses every write in the showcase", async () => {
    current.wsId = await setup({ a1: unit(), a2: unit() });
    current.showcase = true;
    const calls = [
      submit(req("priya", {}), ctx("a1")),
      review(req("marcus", { decision: "approved" }), ctx("a1")),
      publish(req("marcus", {}), ctx("a1")),
      edit(req("priya", { title: "x" }), ctx("a1")),
      merge(req("marcus", { canonicalId: "a1", retiredId: "a2" })),
      resolve(req("dana", { unitId: "a1", otherUnitId: "a2", authoritativeUnitId: "a1", rationale: "x" })),
    ];
    for (const res of await Promise.all(calls)) {
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: INGEST_COPY.showcase });
    }
    expect((await getUnit(current.wsId, "a1")).status).toBe("draft");
  });

  it("rejects a malformed review body with 400", async () => {
    current.wsId = await setup({ a1: unit() });
    const res = await review(req("marcus", { decision: "maybe" }), ctx("a1"));
    expect(res.status).toBe(400);
  });

  it("merges through the API and returns the canonical unit", async () => {
    current.wsId = await setup({ a1: unit({ updatedAt: "2026-06-01T00:00:00.000Z" }), a2: unit() });
    await flag(current.wsId, "a2", "a1");
    const res = await merge(req("marcus", { canonicalId: "a1", retiredId: "a2" }));
    expect(res.status).toBe(200);
    expect(((await res.json()) as Unit).canonicalOf).toEqual(["a2"]);
  });
});
