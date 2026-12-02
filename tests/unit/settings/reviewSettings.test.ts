import { NextRequest } from "next/server";
import { SESSION_COOKIE, signSession } from "@/lib/auth/session";
import { INGEST_COPY } from "@/lib/copy/ingest";
import { PLATFORM_COPY } from "@/lib/copy/platform";
import { getMemoryStore } from "@/lib/db/memoryStore";
import { ws } from "@/lib/db/paths";
import type { AuditEvent } from "@/lib/domain/schemas";
import { readContentGeneration } from "@/lib/retrieval/generation";
import { DEFAULT_REVIEW_RULES, DEFAULT_REVIEW_SETTINGS, type ReviewRules } from "@/lib/settings/reviewRules";
import { getReviewSettings, updateReviewSettings } from "@/lib/settings/reviewSettings";

const current = vi.hoisted(() => ({ wsId: "", showcase: false }));
vi.mock("@/lib/workspace/current", () => ({
  getCurrentWorkspace: async () => ({ wsId: current.wsId, created: false, showcase: current.showcase }),
}));

import { POST as reviewRoute } from "@/app/api/internal/settings/review/route";

const store = getMemoryStore();
const SECRET = "review route secret";
const jordan = { personaId: "jordan", role: "admin" } as const;
const priya = { personaId: "priya", role: "author" } as const;
const R = PLATFORM_COPY.review;

let n = 0;
const auditLog = (wsId: string) => store.list<AuditEvent>(ws(wsId).audit());
const scriptsOffline: ReviewRules = { ...DEFAULT_REVIEW_RULES, onOverdue: { ...DEFAULT_REVIEW_RULES.onOverdue, script: "offline_after_grace" }, graceDays: 7 };

function req(personaId: string, body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/internal/settings/review", {
    method: "POST",
    headers: { cookie: `${SESSION_COOKIE}=${signSession(personaId, SECRET)}`, host: "localhost", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  process.env.STORE = "memory";
  vi.stubEnv("SESSION_SECRET", SECRET);
  current.showcase = false;
  current.wsId = `w-review-settings-${++n}-${Date.now()}`;
});
afterEach(() => vi.unstubAllEnvs());

describe("review settings", () => {
  it("reads the defaults when nothing is saved", async () => {
    expect(await getReviewSettings(current.wsId)).toEqual(DEFAULT_REVIEW_SETTINGS);
  });

  it("saves a change as the next version, audits only the changed values, and bumps the content generation", async () => {
    const wsId = current.wsId;
    const before = await readContentGeneration(wsId);
    const saved = await updateReviewSettings(wsId, jordan, scriptsOffline);
    expect(saved).toMatchObject({ ...scriptsOffline, version: 2, updatedBy: "jordan" });
    expect(await getReviewSettings(wsId)).toMatchObject({ ...scriptsOffline, version: 2 });
    expect(await readContentGeneration(wsId)).not.toBe(before);
    const events = (await auditLog(wsId)).filter((e) => e.action === "review_settings_updated");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actorId: "jordan",
      targetType: "settings",
      targetId: "review",
      before: { version: 1, "onOverdue.script": "flag", graceDays: 14 },
      after: { version: 2, "onOverdue.script": "offline_after_grace", graceDays: 7 },
    });
    await updateReviewSettings(wsId, jordan, { ...scriptsOffline, periodMonths: { article: 6, task: 12, script: 12 } });
    expect((await getReviewSettings(wsId)).version).toBe(3);
  });

  it("refuses a role without the action with an audited 403", async () => {
    await expect(updateReviewSettings(current.wsId, priya, scriptsOffline)).rejects.toMatchObject({ status: 403 });
    expect((await auditLog(current.wsId)).map((e) => e.action)).toEqual(["denied"]);
    expect(await getReviewSettings(current.wsId)).toEqual(DEFAULT_REVIEW_SETTINGS);
  });

  it("refuses values outside the choices and an unchanged set with a 400, saving nothing", async () => {
    const wsId = current.wsId;
    await expect(updateReviewSettings(wsId, jordan, { ...scriptsOffline, graceDays: 10 })).rejects.toMatchObject({ status: 400, message: R.invalid });
    await expect(updateReviewSettings(wsId, jordan, { ...scriptsOffline, version: 9 })).rejects.toMatchObject({ status: 400, message: R.invalid });
    await expect(updateReviewSettings(wsId, jordan, DEFAULT_REVIEW_RULES)).rejects.toMatchObject({ status: 400, message: R.noChange });
    expect(await auditLog(wsId)).toEqual([]);
    expect(await store.get(ws(wsId).reviewSettings())).toBeNull();
  });

  it("the route saves for the Admin and refuses other roles and the shared demo", async () => {
    expect((await reviewRoute(req("jordan", scriptsOffline))).status).toBe(200);
    expect((await reviewRoute(req("dana", DEFAULT_REVIEW_RULES))).status).toBe(403);
    current.showcase = true;
    current.wsId = "showcase";
    const res = await reviewRoute(req("jordan", scriptsOffline));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: INGEST_COPY.showcase });
    expect(await store.get(ws("showcase").reviewSettings())).toBeNull();
  });
});
