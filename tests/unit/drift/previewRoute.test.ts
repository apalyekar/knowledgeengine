import { NextRequest } from "next/server";
import { SESSION_COOKIE, signSession } from "@/lib/auth/session";
import { getMemoryStore } from "@/lib/db/memoryStore";
import { ws } from "@/lib/db/paths";
import { PREVIEWS_PER_MINUTE } from "@/lib/drift/preview";
import { resetRateLimits } from "@/lib/workspace/rateLimit";

const current = vi.hoisted(() => ({ wsId: "", showcase: false }));
vi.mock("@/lib/workspace/current", () => ({
  getCurrentWorkspace: async () => ({ wsId: current.wsId, created: false, showcase: current.showcase }),
}));

import { GET as previewRoute } from "@/app/api/internal/drift/preview/route";

const store = getMemoryStore();
const SECRET = "preview route secret";
let n = 0;

const req = (personaId: string, ip = "203.0.113.9") =>
  new NextRequest("http://localhost/api/internal/drift/preview?sourceId=rx-pricing", {
    headers: { cookie: `${SESSION_COOKIE}=${signSession(personaId, SECRET)}`, host: "localhost", "x-forwarded-for": ip },
  });

beforeEach(() => {
  vi.stubEnv("SESSION_SECRET", SECRET);
  vi.stubEnv("STORE", "memory");
  resetRateLimits();
  current.showcase = false;
  current.wsId = `w-preview-route-${++n}-${Date.now()}`;
});
afterEach(() => vi.unstubAllEnvs());

describe("GET /api/internal/drift/preview", () => {
  it("refuses roles that cannot compare with a 403, audited in their own workspace", async () => {
    expect((await previewRoute(req("dana"))).status).toBe(403);
    expect((await store.list(ws(current.wsId).audit())).length).toBe(1);
  });

  it("never writes a refusal into the shared showcase", async () => {
    current.showcase = true;
    current.wsId = "showcase";
    const before = (await store.list(ws("showcase").audit())).length;
    expect((await previewRoute(req("sam"))).status).toBe(403);
    expect((await store.list(ws("showcase").audit())).length).toBe(before);
  });

  it("lets an Author through (404 with nothing to preview here) and rate limits by address", async () => {
    const first = await previewRoute(req("priya", "198.51.100.20"));
    expect(first.status).toBe(404);
    for (let i = 1; i < PREVIEWS_PER_MINUTE; i++) await previewRoute(req("priya", "198.51.100.20"));
    const limited = await previewRoute(req("priya", "198.51.100.20"));
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toMatch(/^\d+$/);
  });
});
