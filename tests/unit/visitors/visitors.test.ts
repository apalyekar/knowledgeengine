import { NextRequest } from "next/server";
import { MemoryStore, getMemoryStore } from "@/lib/db/memoryStore";
import { VISITOR_SESSIONS, visitorSessionPath } from "@/lib/db/paths";
import { SESSION_COOKIE, readSession } from "@/lib/auth/session";
import { resetRateLimits } from "@/lib/workspace/rateLimit";
import { isPublicAddress, locate, setLocator, type Locator } from "@/lib/visitors/locate";
import {
  VISITOR_RETENTION_MS,
  cleanTimeZone,
  recordSignIn,
  resetLookupReuse,
  type NewVisit,
  type VisitorSession,
} from "@/lib/visitors/record";
import { SEEN_INTERVAL_MS, noteSeen, resetSeen, seenDue } from "@/lib/visitors/seen";
import { isRetained, loadVisitorPage, visitorFilters } from "@/lib/visitors/list";
import { summarizeUserAgent } from "@/lib/visitors/userAgent";
import { visitorStatus } from "@/lib/visitors/format";
import { DELETE, POST } from "@/app/api/internal/session/route";

const PUBLIC_IP = "8.8.4.4";
const NOW = Date.parse("2026-12-01T12:00:00.000Z");
const HOUR = 3600_000;
const DAY = 24 * HOUR;

const VISIT: NewVisit = {
  signInName: "priya.author",
  personaId: "priya",
  role: "author",
  owner: false,
  wsId: "abcdef0123456789abcdef01",
  timeZone: "Europe/London",
  browser: "Firefox on Linux, desktop",
};

const CHROME_WINDOWS =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const FIREFOX_LINUX = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";

afterEach(() => {
  setLocator(null);
  resetLookupReuse();
  resetSeen();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("visitor record", () => {
  it("stores the location but never the address", async () => {
    const seen: string[] = [];
    setLocator(async (address) => {
      seen.push(address);
      return { city: "Mountain View", region: "California", country: "United States" };
    });
    const store = new MemoryStore();
    await recordSignIn("c".repeat(24), VISIT, PUBLIC_IP, NOW, store);
    expect(seen).toEqual([PUBLIC_IP]);
    const doc = await store.get<VisitorSession>(visitorSessionPath("c".repeat(24)));
    expect(doc).toMatchObject({
      ...VISIT,
      startedAt: "2026-12-01T12:00:00.000Z",
      lastSeenAt: "2026-12-01T12:00:00.000Z",
      sessionExpiresAt: "2026-12-01T20:00:00.000Z",
      city: "Mountain View",
      region: "California",
      country: "United States",
    });
    expect(doc!.expireAt).toEqual(new Date(NOW + VISITOR_RETENTION_MS));
    expect(JSON.stringify(doc)).not.toContain(PUBLIC_IP);
  });

  it("leaves the location blank when the lookup fails or finds nothing", async () => {
    const failing: Locator[] = [async () => Promise.reject(new Error("down")), async () => null];
    for (const locator of failing) {
      resetLookupReuse();
      setLocator(locator);
      const store = new MemoryStore();
      await recordSignIn("d".repeat(24), VISIT, PUBLIC_IP, NOW, store);
      const doc = await store.get<VisitorSession>(visitorSessionPath("d".repeat(24)));
      expect(doc?.signInName).toBe("priya.author");
      expect(doc?.city ?? doc?.region ?? doc?.country).toBeUndefined();
    }
  });

  it("reuses the lookup of the signed in session a sign in replaces, for 10 minutes, never by workspace", async () => {
    const locator = vi.fn<Locator>(async () => ({ city: "Oslo", country: "Norway" }));
    setLocator(locator);
    const store = new MemoryStore();
    await recordSignIn("1".repeat(24), VISIT, PUBLIC_IP, NOW, store);
    // Same workspace, no previous session: a fresh lookup (the showcase workspace is shared by many visitors).
    await recordSignIn("2".repeat(24), VISIT, PUBLIC_IP, NOW + 60_000, store);
    expect(locator).toHaveBeenCalledTimes(2);
    // Replacing session 1 within 10 minutes reuses its result, and the chain keeps the original lookup time.
    await recordSignIn("3".repeat(24), VISIT, PUBLIC_IP, NOW + 5 * 60_000, store, "1".repeat(24));
    expect(locator).toHaveBeenCalledTimes(2);
    expect((await store.get<VisitorSession>(visitorSessionPath("3".repeat(24))))?.city).toBe("Oslo");
    await recordSignIn("4".repeat(24), VISIT, PUBLIC_IP, NOW + 11 * 60_000, store, "3".repeat(24));
    expect(locator).toHaveBeenCalledTimes(3);
  });

  it("reads the replaced session's location from its record on another instance", async () => {
    const locator = vi.fn<Locator>(async () => ({ city: "Elsewhere" }));
    setLocator(locator);
    const store = new MemoryStore();
    await store.set(visitorSessionPath("5".repeat(24)), { ...VISIT, startedAt: new Date(NOW).toISOString(), city: "Bergen", country: "Norway" });
    await recordSignIn("6".repeat(24), VISIT, PUBLIC_IP, NOW + 60_000, store, "5".repeat(24));
    expect(locator).not.toHaveBeenCalled();
    expect(await store.get<VisitorSession>(visitorSessionPath("6".repeat(24)))).toMatchObject({ city: "Bergen", country: "Norway" });
    expect((await store.get<Record<string, unknown>>(visitorSessionPath("6".repeat(24))))?.previousVid).toBeUndefined();
  });

  it("skips the lookup for private, loopback and unknown addresses", async () => {
    const locator = vi.fn<Locator>(async () => ({ city: "x" }));
    setLocator(locator);
    const skipped = [
      "local",
      "127.0.0.1",
      "10.1.2.3",
      "192.168.0.4",
      "172.20.0.1",
      "169.254.1.1",
      "100.64.0.1",
      "::1",
      "fd00::1",
      "fe80::1",
      "203.0.113.9",
      "::ffff:10.0.0.1",
      "192.88.99.1",
      "::1.2.3.4",
      "2001:0:4136:e378::1",
      "2002:c000:0204::1",
      "100::1",
      "",
    ];
    for (const a of skipped) {
      expect(isPublicAddress(a)).toBe(false);
      expect(await locate(a)).toBeNull();
    }
    expect(locator).not.toHaveBeenCalled();
    expect(isPublicAddress(PUBLIC_IP)).toBe(true);
    expect(isPublicAddress("2606:4700::1111")).toBe(true);
  });

  it("gives up after the timeout, without retrying", async () => {
    let calls = 0;
    let aborted = false;
    setLocator((_a, signal) => {
      calls++;
      signal.addEventListener("abort", () => (aborted = true));
      return new Promise(() => {});
    });
    const started = Date.now();
    expect(await locate(PUBLIC_IP, 50)).toBeNull();
    expect(Date.now() - started).toBeLessThan(1500);
    expect(calls).toBe(1);
    expect(aborted).toBe(true);
  });

  it("makes no lookup when IP_LOOKUP is off", async () => {
    vi.stubEnv("IP_LOOKUP", "off");
    const locator = vi.fn<Locator>(async () => ({ city: "x" }));
    setLocator(locator);
    expect(await locate(PUBLIC_IP)).toBeNull();
    expect(locator).not.toHaveBeenCalled();
  });

  it("accepts only sane time zones", () => {
    expect(cleanTimeZone("Europe/London")).toBe("Europe/London");
    expect(cleanTimeZone("America/Argentina/Buenos_Aires")).toBe("America/Argentina/Buenos_Aires");
    expect(cleanTimeZone("UTC")).toBe("UTC");
    for (const bad of ["", "<script>", "Europe/Nowhere_At_All", "a".repeat(80), "../../etc", 42, undefined]) {
      expect(cleanTimeZone(bad)).toBeUndefined();
    }
  });

  it("summarizes a user agent briefly", () => {
    expect(summarizeUserAgent(CHROME_WINDOWS)).toBe("Chrome on Windows, desktop");
    expect(summarizeUserAgent(`${CHROME_WINDOWS} Edg/140.0.0.0`)).toBe("Edge on Windows, desktop");
    expect(
      summarizeUserAgent(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
      ),
    ).toBe("Safari on iOS, phone");
    expect(
      summarizeUserAgent("Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36"),
    ).toBe("Chrome on Android, phone");
    expect(summarizeUserAgent(FIREFOX_LINUX)).toBe("Firefox on Linux, desktop");
    expect(summarizeUserAgent("")).toBe("Unknown browser");
    expect(summarizeUserAgent("curl/8.5.0")).toBe("Automated client");
  });
});

describe("sign in and sign out record the visit", () => {
  const SECRET = "visitor route secret";

  beforeEach(() => {
    vi.stubEnv("SESSION_SECRET", SECRET);
    vi.stubEnv("DEMO_PASSWORD", "");
    vi.stubEnv("NODE_ENV", "test");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    resetRateLimits();
  });

  it("writes one record per sign in after the response, and sets endedAt on sign out", async () => {
    setLocator(async () => ({ city: "Paris", country: "France" }));
    const req = new NextRequest("http://localhost/api/internal/session", {
      method: "POST",
      headers: {
        host: "localhost",
        "content-type": "application/x-www-form-urlencoded",
        "x-forwarded-for": `198.51.100.7, ${PUBLIC_IP}`,
        "user-agent": FIREFOX_LINUX,
        "x-ae-ws": "abcdef0123456789abcdef01",
      },
      body: new URLSearchParams({ username: "marcus.reviewer", tz: "Asia/Tokyo" }).toString(),
    });
    const res = await POST(req);
    expect(res.status).toBe(303);
    const token = /ae_session=([^;]+)/.exec(res.headers.get("set-cookie") ?? "")![1]!;
    const vid = readSession(token, SECRET)!.vid!;
    const path = visitorSessionPath(vid);
    await vi.waitFor(async () => expect((await getMemoryStore().get<VisitorSession>(path))?.city).toBe("Paris"));
    const doc = (await getMemoryStore().get<VisitorSession>(path))!;
    expect(doc).toMatchObject({
      signInName: "marcus.reviewer",
      personaId: "marcus",
      role: "reviewer",
      owner: false,
      wsId: "abcdef0123456789abcdef01",
      timeZone: "Asia/Tokyo",
      browser: "Firefox on Linux, desktop",
      country: "France",
    });
    expect(JSON.stringify(doc)).not.toContain(PUBLIC_IP);
    expect(doc.endedAt).toBeUndefined();

    const out = await DELETE(
      new NextRequest("http://localhost/api/internal/session", {
        method: "DELETE",
        headers: { host: "localhost", cookie: `${SESSION_COOKIE}=${token}` },
      }),
    );
    expect(out.status).toBe(204);
    await vi.waitFor(async () => expect((await getMemoryStore().get<VisitorSession>(path))?.endedAt).toBeTruthy());
  });
});

describe("last seen throttling", () => {
  it("allows one write per record every five minutes", () => {
    const vid = "e".repeat(24);
    expect(seenDue(vid, NOW)).toBe(true);
    expect(seenDue(vid, NOW + 1000)).toBe(false);
    expect(seenDue(vid, NOW + SEEN_INTERVAL_MS - 1)).toBe(false);
    expect(seenDue(vid, NOW + SEEN_INTERVAL_MS)).toBe(true);
    expect(seenDue("f".repeat(24), NOW + 1000)).toBe(true);
  });

  it("updates lastSeenAt at most once per interval and never throws", async () => {
    const vid = "a1".repeat(12);
    const path = visitorSessionPath(vid);
    const store = getMemoryStore();
    await store.set(path, { signInName: "x", startedAt: new Date(NOW).toISOString(), lastSeenAt: new Date(NOW).toISOString() });
    const update = vi.spyOn(store, "update");
    noteSeen(vid, NOW + 1);
    noteSeen(vid, NOW + 2);
    noteSeen(vid, NOW + 3);
    await vi.waitFor(async () => expect((await store.get<VisitorSession>(path))?.lastSeenAt).toBe(new Date(NOW + 1).toISOString()));
    expect(update).toHaveBeenCalledTimes(1);
    // A record that does not exist (written by another instance, or already removed) is swallowed.
    expect(() => noteSeen("9".repeat(24), NOW)).not.toThrow();
    expect(() => noteSeen(undefined, NOW)).not.toThrow();
  });
});

describe("visitor list", () => {
  const record = (startedAt: number, extra: Partial<VisitorSession> = {}): VisitorSession => ({
    ...VISIT,
    startedAt: new Date(startedAt).toISOString(),
    lastSeenAt: new Date(startedAt).toISOString(),
    sessionExpiresAt: new Date(startedAt + 8 * HOUR).toISOString(),
    expireAt: new Date(startedAt + VISITOR_RETENTION_MS),
    ...extra,
  });

  it("reads only the newest records up to the cap", async () => {
    const store = new MemoryStore();
    for (let i = 0; i < 5; i++) await store.set(`${VISITOR_SESSIONS}/r${i}`, record(NOW - (i + 1) * HOUR));
    const list = vi.spyOn(store, "list");
    const page = await loadVisitorPage(visitorFilters({}), 1, 25, NOW, store, 3);
    expect(list).toHaveBeenCalledWith(VISITOR_SESSIONS, [], ["startedAt", "desc"], 3, expect.anything());
    expect(page.items.map((i) => i.id)).toEqual(["r0", "r1", "r2"]);
    expect(page.capped).toBe(true);
    expect((await loadVisitorPage(visitorFilters({}), 1, 25, NOW, store, 10)).capped).toBe(false);
  });

  it("skips records past expireAt that the TTL policy has not removed yet", async () => {
    const store = new MemoryStore();
    await store.set(`${VISITOR_SESSIONS}/fresh`, record(NOW - 2 * DAY, { city: "Lyon", country: "France" }));
    await store.set(`${VISITOR_SESSIONS}/stale`, record(NOW - 31 * DAY));
    await store.set(`${VISITOR_SESSIONS}/expiredearly`, record(NOW - 2 * DAY, { expireAt: new Date(NOW - 1) }));
    const { expireAt: _e, ...noExpire } = record(NOW - 40 * DAY);
    void _e;
    await store.set(`${VISITOR_SESSIONS}/noexpire`, noExpire);
    await store.set(`${VISITOR_SESSIONS}/own`, record(NOW - 2 * HOUR, { owner: true, signInName: "Owner", personaId: "jordan", role: "admin" }));

    const all = await loadVisitorPage(visitorFilters({}), 1, 25, NOW, store);
    expect(all.items.map((i) => i.id)).toEqual(["own", "fresh"]);
    expect(all.items.every((i) => !("expireAt" in i))).toBe(true);
    expect(all.summary).toEqual({ sessions: 2, names: 2, topLocations: [{ place: "Lyon, France", count: 1 }] });

    const hidden = await loadVisitorPage(visitorFilters({ own: "hide" }), 1, 25, NOW, store);
    expect(hidden.items.map((i) => i.id)).toEqual(["fresh"]);
    const today = await loadVisitorPage(visitorFilters({ range: "24h" }), 1, 25, NOW, store);
    expect(today.items.map((i) => i.id)).toEqual(["own"]);
    const paged = await loadVisitorPage(visitorFilters({}), 2, 1, NOW, store);
    expect(paged).toMatchObject({ page: 2, pages: 2, total: 2 });
    expect(paged.items.map((i) => i.id)).toEqual(["fresh"]);
  });

  it("reads expiry from a Firestore timestamp, a date or the start time", () => {
    expect(isRetained({ expireAt: { toMillis: () => NOW + 1 } }, NOW)).toBe(true);
    expect(isRetained({ expireAt: { toMillis: () => NOW } }, NOW)).toBe(false);
    expect(isRetained({ expireAt: new Date(NOW - 1) }, NOW)).toBe(false);
    expect(isRetained({ startedAt: new Date(NOW - 1000).toISOString() }, NOW)).toBe(true);
    expect(isRetained({}, NOW)).toBe(false);
  });

  it("keeps only known filter values", () => {
    expect(visitorFilters({ range: "7d", own: "hide" })).toEqual({ range: "7d", hideOwn: true });
    expect(visitorFilters({ range: "constructor", own: "yes" })).toEqual({ range: "30d", hideOwn: false });
  });

  it("shows signed out, active or expired", () => {
    const r = record(NOW - HOUR);
    expect(visitorStatus(r, NOW)).toBe("active");
    expect(visitorStatus(r, NOW + 8 * HOUR)).toBe("expired");
    expect(visitorStatus({ ...r, endedAt: new Date(NOW).toISOString() }, NOW)).toBe("signedOut");
  });
});
