import { NextRequest } from "next/server";
import { SESSION_COOKIE, signSession } from "@/lib/auth/session";
import { INGEST_COPY } from "@/lib/copy/ingest";
import { PLATFORM_COPY } from "@/lib/copy/platform";
import { getMemoryStore } from "@/lib/db/memoryStore";
import { ws } from "@/lib/db/paths";
import type { AuditEvent } from "@/lib/domain/schemas";
import { belowDefault, clampThresholds, DEFAULT_THRESHOLDS, THRESHOLD_BOUNDS, THRESHOLD_KEYS, thresholdsProblem } from "@/lib/settings/thresholdRules";
import { getSavedThresholds, getThresholds } from "@/lib/settings/thresholds";
import { updateThresholds } from "@/lib/settings/updateThresholds";

const current = vi.hoisted(() => ({ wsId: "", showcase: false }));
vi.mock("@/lib/workspace/current", () => ({
  getCurrentWorkspace: async () => ({ wsId: current.wsId, created: false, showcase: current.showcase }),
}));

import { POST as thresholdsRoute } from "@/app/api/internal/settings/thresholds/route";
import { POST as resetRoute } from "@/app/api/internal/workspace/reset/route";
import { POST as proposeRoute } from "@/app/api/internal/risk-policy/propose/route";
import { POST as decideRoute } from "@/app/api/internal/risk-policy/decide/route";

const store = getMemoryStore();
const SECRET = "thresholds route secret";
const jordan = { personaId: "jordan", role: "admin" } as const;
const priya = { personaId: "priya", role: "author" } as const;
const S = PLATFORM_COPY.settings;

let n = 0;
const freshWs = () => `w-thresholds-${++n}-${Date.now()}`;
const auditLog = (wsId: string) => store.list<AuditEvent>(ws(wsId).audit());
const valid = { ...DEFAULT_THRESHOLDS, retrievalMin: 0.4 };

function req(personaId: string, body: unknown, url = "http://localhost/api/internal/settings/thresholds"): NextRequest {
  return new NextRequest(url, {
    method: "POST",
    headers: { cookie: `${SESSION_COOKIE}=${signSession(personaId, SECRET)}`, host: "localhost", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  process.env.STORE = "memory";
  vi.stubEnv("SESSION_SECRET", SECRET);
  current.showcase = false;
  current.wsId = freshWs();
});
afterEach(() => vi.unstubAllEnvs());

describe("thresholdsProblem", () => {
  it("accepts the defaults, which sit inside every bound", () => {
    expect(thresholdsProblem(DEFAULT_THRESHOLDS)).toBeNull();
    for (const k of THRESHOLD_KEYS) {
      expect(DEFAULT_THRESHOLDS[k]).toBeGreaterThanOrEqual(THRESHOLD_BOUNDS[k].min);
      expect(DEFAULT_THRESHOLDS[k]).toBeLessThanOrEqual(THRESHOLD_BOUNDS[k].max);
    }
  });

  it("refuses values outside the bounds, naming the field and the range", () => {
    expect(thresholdsProblem({ ...DEFAULT_THRESHOLDS, retrievalMin: 0.01 })).toBe(S.outOfRange(S.fields.retrievalMin.label, 0.2, 0.95));
    expect(thresholdsProblem({ ...DEFAULT_THRESHOLDS, groundingMin: 1.2 })).toBe(S.outOfRange(S.fields.groundingMin.label, 0.5, 0.99));
  });

  it("keeps the search and grounding floors high enough that partly supported answers cannot go out (spec 7.17a)", () => {
    expect(THRESHOLD_BOUNDS.groundingMin.min).toBeGreaterThanOrEqual(0.5);
    expect(THRESHOLD_BOUNDS.retrievalMin.min).toBeGreaterThanOrEqual(0.2);
    expect(thresholdsProblem({ ...DEFAULT_THRESHOLDS, groundingMin: 0.49 })).not.toBeNull();
    expect(thresholdsProblem({ ...DEFAULT_THRESHOLDS, groundingMin: 0.5 })).toBeNull();
    expect(thresholdsProblem({ ...DEFAULT_THRESHOLDS, retrievalMin: 0.19 })).not.toBeNull();
    expect(thresholdsProblem({ ...DEFAULT_THRESHOLDS, retrievalMin: 0.2 })).toBeNull();
  });

  it("refuses missing, extra, non numeric and non finite values", () => {
    const { retrievalMin: _drop, ...missing } = DEFAULT_THRESHOLDS;
    void _drop;
    expect(thresholdsProblem(missing)).toBe(S.invalid);
    expect(thresholdsProblem({ ...DEFAULT_THRESHOLDS, extra: 1 })).toBe(S.invalid);
    expect(thresholdsProblem({ ...DEFAULT_THRESHOLDS, retrievalMin: "0.4" })).toBe(S.invalid);
    expect(thresholdsProblem({ ...DEFAULT_THRESHOLDS, retrievalMin: Number.NaN })).toBe(S.invalid);
    expect(thresholdsProblem(null)).toBe(S.invalid);
  });

  it("keeps the near duplicate similarity below the duplicate similarity", () => {
    expect(thresholdsProblem({ ...DEFAULT_THRESHOLDS, duplicateCosine: 0.9, nearDuplicateCosine: 0.9 })).toBe(S.nearAboveDuplicate);
  });
});

describe("belowDefault", () => {
  it("lists only values that loosen a safeguard below its default", () => {
    expect(belowDefault(DEFAULT_THRESHOLDS)).toEqual([]);
    expect(belowDefault({ ...DEFAULT_THRESHOLDS, groundingMin: 0.55, retrievalMin: 0.3 })).toEqual(["retrievalMin", "groundingMin"]);
    expect(belowDefault({ ...DEFAULT_THRESHOLDS, classificationMinConfidence: 0.6 })).toEqual(["classificationMinConfidence"]);
    // A lower duplicate similarity flags more pairs, which is stricter, so it needs no confirm.
    expect(belowDefault({ ...DEFAULT_THRESHOLDS, duplicateCosine: 0.9, nearDuplicateCosine: 0.8 })).toEqual([]);
    expect(belowDefault({ ...DEFAULT_THRESHOLDS, groundingMin: 0.7 })).toEqual([]);
  });
});

describe("clamping on read", () => {
  it("clampThresholds brings every value inside its bounds and keeps near duplicate below duplicate", () => {
    expect(clampThresholds(DEFAULT_THRESHOLDS)).toEqual(DEFAULT_THRESHOLDS);
    expect(
      clampThresholds({ retrievalMin: 0.01, groundingMin: 0.1, duplicateCosine: 2, nearDuplicateCosine: 2, classificationMinConfidence: Number.NaN }),
    ).toEqual({ retrievalMin: 0.2, groundingMin: 0.5, duplicateCosine: 0.999, nearDuplicateCosine: 0.99, classificationMinConfidence: 0.7 });
    const crossed = clampThresholds({ ...DEFAULT_THRESHOLDS, duplicateCosine: 0.85, nearDuplicateCosine: 0.9 });
    expect(crossed.nearDuplicateCosine).toBeCloseTo(0.84);
    expect(crossed.nearDuplicateCosine).toBeLessThan(crossed.duplicateCosine);
  });

  it("a stored value below a floor is never served, and the editor shows the clamped value", async () => {
    const wsId = current.wsId;
    vi.stubEnv("AI", "live");
    await store.set(ws(wsId).thresholds(), { retrievalMin: 0.15, groundingMin: 0.3 });
    expect(await getThresholds(wsId)).toMatchObject({ retrievalMin: 0.2, groundingMin: 0.5 });
    expect(await getSavedThresholds(wsId)).toMatchObject({ retrievalMin: 0.2, groundingMin: 0.5 });
  });

  it("only with fake AI and the memory store may tests lower the search score, never the grounding score", async () => {
    const wsId = current.wsId;
    vi.stubEnv("AI", "fake");
    await store.set(ws(wsId).thresholds(), { retrievalMin: 0.15, groundingMin: 0.3 });
    expect(await getThresholds(wsId)).toMatchObject({ retrievalMin: 0.15, groundingMin: 0.5 });
    expect((await getSavedThresholds(wsId)).retrievalMin).toBe(0.2);
    vi.stubEnv("NODE_ENV", "production");
    expect((await getThresholds(wsId)).retrievalMin).toBe(0.2);
  });
});

describe("updateThresholds", () => {
  it("saves, audits only the changed values, and is read back by getThresholds", async () => {
    const wsId = current.wsId;
    await updateThresholds(wsId, jordan, valid);
    expect(await getThresholds(wsId)).toEqual(valid);
    const events = (await auditLog(wsId)).filter((e) => e.action === "thresholds_updated");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ actorId: "jordan", targetType: "settings", targetId: "thresholds", before: { retrievalMin: 0.35 }, after: { retrievalMin: 0.4 } });
  });

  it("refuses a role without the action with an audited 403", async () => {
    const wsId = current.wsId;
    await expect(updateThresholds(wsId, priya, valid)).rejects.toMatchObject({ status: 403 });
    expect((await auditLog(wsId)).map((e) => e.action)).toEqual(["denied"]);
    expect(await getThresholds(wsId)).toEqual(DEFAULT_THRESHOLDS);
  });

  it("refuses out of range values and an unchanged set with a 400, saving nothing", async () => {
    const wsId = current.wsId;
    await expect(updateThresholds(wsId, jordan, { ...valid, retrievalMin: 2 })).rejects.toMatchObject({ status: 400 });
    await expect(updateThresholds(wsId, jordan, DEFAULT_THRESHOLDS)).rejects.toMatchObject({ status: 400, message: S.noChange });
    expect(await auditLog(wsId)).toEqual([]);
  });
});

describe("platform write routes", () => {
  it("the thresholds route saves for the Admin", async () => {
    const res = await thresholdsRoute(req("jordan", valid));
    expect(res.status).toBe(200);
    expect(await getThresholds(current.wsId)).toEqual(valid);
  });

  it("the thresholds route gives another role an audited 403", async () => {
    const res = await thresholdsRoute(req("dana", valid));
    expect(res.status).toBe(403);
    expect((await auditLog(current.wsId)).map((e) => e.action)).toEqual(["denied"]);
  });

  it("every platform write refuses the shared demo with the showcase copy and writes nothing", async () => {
    current.showcase = true;
    current.wsId = "showcase";
    const calls: [string, Promise<Response>][] = [
      ["thresholds", thresholdsRoute(req("jordan", valid))],
      ["reset", resetRoute(req("jordan", {}, "http://localhost/api/internal/workspace/reset"))],
      ["propose", proposeRoute(req("jordan", { baseVersion: 1, rules: [] }, "http://localhost/api/internal/risk-policy/propose"))],
      ["decide", decideRoute(req("dana", { version: 2, decision: "approved" }, "http://localhost/api/internal/risk-policy/decide"))],
    ];
    for (const [name, call] of calls) {
      const res = await call;
      expect(res.status, name).toBe(403);
      expect(await res.json(), name).toEqual({ error: INGEST_COPY.showcase });
    }
    expect(INGEST_COPY.showcase).toBe("Editing is turned off in the shared demo.");
    expect(await auditLog("showcase")).toEqual([]);
    expect(await store.get(ws("showcase").thresholds())).toBeNull();
  });
});
