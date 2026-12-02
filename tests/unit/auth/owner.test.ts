import { NextRequest } from "next/server";
import {
  OWNER_PERSONA_ID,
  OWNER_SESSION_MAX_MS,
  checkOwnerPassword,
  isOwnerUsername,
  ownerBinding,
  ownerSignInEnabled,
} from "@/lib/auth/owner";
import { assertOwner, isOwnerSession, isOwnerSessionLive } from "@/lib/auth/page";
import { SESSION_COOKIE, readSession, signSession } from "@/lib/auth/session";
import { personaById } from "@/lib/auth/personas";
import { getMemoryStore } from "@/lib/db/memoryStore";
import { visitorSessionPath } from "@/lib/db/paths";
import { resetRateLimits } from "@/lib/workspace/rateLimit";
import { setLocator } from "@/lib/visitors/locate";
import { resetEnded, sessionEnded } from "@/lib/visitors/revoked";
import { DELETE, FAILED_SIGN_INS_PER_MINUTE, POST } from "@/app/api/internal/session/route";
import { OWNER_ONLY_INTERNAL, proxy } from "@/proxy";

/** TEST ONLY values; the real owner id and password are never committed. */
const OWNER_ID = "Unit.Owner@Example.Invalid";
const OWNER_PASSWORD = "unit test owner password";
const DEMO_PASSWORD = "unit test demo password";
const SECRET = "owner route secret";

let address = 0;
const fromNewAddress = () => ({ "x-forwarded-for": `203.0.113.${++address}` });

function form(fields: Record<string, string>, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest("http://localhost/api/internal/session", {
    method: "POST",
    headers: { host: "localhost", "content-type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(fields).toString(),
  });
}

function json(fields: Record<string, string>): NextRequest {
  return new NextRequest("http://localhost/api/internal/session", {
    method: "POST",
    headers: { host: "localhost", "content-type": "application/json", ...fromNewAddress() },
    body: JSON.stringify(fields),
  });
}

function cookieToken(res: Response): string | undefined {
  const match = /ae_session=([^;]+)/.exec(res.headers.get("set-cookie") ?? "");
  return match?.[1];
}

const withCookie = (token: string) => ({ ...fromNewAddress(), cookie: `${SESSION_COOKIE}=${token}` });

/** An owner token as the route issues it. */
function ownerToken(since: number, vid = "a".repeat(24), now = since): string {
  return signSession("jordan", SECRET, now, { owner: true, vid, ownerKey: ownerBinding(SECRET)!, ownerSince: since });
}

beforeEach(() => {
  vi.stubEnv("SESSION_SECRET", SECRET);
  vi.stubEnv("DEMO_PASSWORD", DEMO_PASSWORD);
  vi.stubEnv("OWNER_ID", OWNER_ID);
  vi.stubEnv("OWNER_PASSWORD", OWNER_PASSWORD);
  setLocator(async () => null);
  resetRateLimits();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  setLocator(null);
  resetEnded();
});

describe("owner credential check", () => {
  it("matches the owner id trimmed and in any case", () => {
    expect(ownerSignInEnabled()).toBe(true);
    for (const typed of [OWNER_ID, OWNER_ID.toLowerCase(), OWNER_ID.toUpperCase(), `  ${OWNER_ID}  `]) {
      expect(isOwnerUsername(typed)).toBe(true);
    }
    for (const typed of ["", "jordan.admin", `${OWNER_ID}x`, undefined, null]) expect(isOwnerUsername(typed)).toBe(false);
  });

  it("accepts only the exact owner password", () => {
    expect(checkOwnerPassword(OWNER_PASSWORD)).toBe(true);
    for (const wrong of ["", undefined, null, OWNER_PASSWORD.toUpperCase(), `${OWNER_PASSWORD} `, DEMO_PASSWORD]) {
      expect(checkOwnerPassword(wrong)).toBe(false);
    }
  });

  it("ignores one trailing newline in the password secret", () => {
    vi.stubEnv("OWNER_PASSWORD", `${OWNER_PASSWORD}\n`);
    expect(checkOwnerPassword(OWNER_PASSWORD)).toBe(true);
    expect(checkOwnerPassword(`${OWNER_PASSWORD}\n`)).toBe(false);
  });

  it("ignores a Windows line ending or a lone carriage return at the end of the password secret", () => {
    for (const ending of ["\r\n", "\r"]) {
      vi.stubEnv("OWNER_PASSWORD", `${OWNER_PASSWORD}${ending}`);
      expect(checkOwnerPassword(OWNER_PASSWORD)).toBe(true);
    }
  });

  it("stays off when the owner id is a demo username", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("OWNER_ID", "Jordan.Admin");
    expect(ownerSignInEnabled()).toBe(false);
    expect(isOwnerUsername("jordan.admin")).toBe(false);
  });

  it("is off when either value is unset", () => {
    vi.stubEnv("OWNER_PASSWORD", "");
    expect(ownerSignInEnabled()).toBe(false);
    expect(isOwnerUsername(OWNER_ID)).toBe(false);
    expect(checkOwnerPassword("")).toBe(false);
    vi.stubEnv("OWNER_PASSWORD", OWNER_PASSWORD);
    vi.stubEnv("OWNER_ID", "   ");
    expect(ownerSignInEnabled()).toBe(false);
    expect(isOwnerUsername("")).toBe(false);
    expect(checkOwnerPassword(OWNER_PASSWORD)).toBe(false);
  });
});

describe("owner flag in the signed session", () => {
  it("round trips only when signed, and ordinary tokens carry no owner parts", () => {
    const now = 1_800_000_000_000;
    const owner = readSession(ownerToken(now), SECRET, now + 1);
    expect(owner).toMatchObject({ personaId: "jordan", role: "admin", owner: true, vid: "a".repeat(24), ownerSince: now });
    expect(typeof owner?.ownerKey).toBe("string");
    const plain = readSession(signSession("jordan", SECRET, now), SECRET, now + 1);
    expect(plain).toEqual({ personaId: "jordan", role: "admin", exp: expect.any(Number) });
    // An owner flag without its binding is never written.
    expect(readSession(signSession("jordan", SECRET, now, { owner: true }), SECRET, now + 1)?.owner).toBeUndefined();
  });

  it("rejects a forged payload", () => {
    const now = Date.now();
    // Editing the payload breaks the signature.
    const [payload, sig] = signSession("jordan", SECRET, now).split(".");
    const data = JSON.parse(Buffer.from(payload!, "base64url").toString("utf8"));
    const edited = `${Buffer.from(JSON.stringify({ ...data, owner: true, ok: ownerBinding(SECRET), os: now })).toString("base64url")}.${sig}`;
    expect(readSession(edited, SECRET, now + 1)).toBeNull();
    // A correctly signed token with a wrong binding, or a binding made with another secret, is not an owner session.
    const wrongKey = readSession(signSession("jordan", SECRET, now, { owner: true, ownerKey: "x".repeat(43), ownerSince: now }), SECRET);
    expect(wrongKey?.owner).toBe(true);
    expect(isOwnerSession(wrongKey)).toBe(false);
    const otherSecret = signSession("jordan", SECRET, now, { owner: true, ownerKey: ownerBinding("another secret")!, ownerSince: now });
    expect(isOwnerSession(readSession(otherSecret, SECRET))).toBe(false);
    expect(isOwnerSession(readSession(ownerToken(now), SECRET))).toBe(true);
  });

  it("ends every owner session when the owner password or id is rotated, or the path is turned off", () => {
    const session = readSession(ownerToken(Date.now()), SECRET);
    expect(isOwnerSession(session)).toBe(true);
    vi.stubEnv("OWNER_PASSWORD", "a rotated unit test owner password");
    expect(isOwnerSession(session)).toBe(false);
    vi.stubEnv("OWNER_PASSWORD", OWNER_PASSWORD);
    vi.stubEnv("OWNER_ID", "rotated.owner@example.invalid");
    expect(isOwnerSession(session)).toBe(false);
    vi.stubEnv("OWNER_ID", "");
    expect(isOwnerSession(session)).toBe(false);
  });

  it("lasts at most 8 hours from the owner sign in", () => {
    const since = Date.now() - OWNER_SESSION_MAX_MS + 60_000;
    const session = readSession(ownerToken(since, "a".repeat(24), Date.now()), SECRET);
    expect(isOwnerSession(session)).toBe(true);
    expect(isOwnerSession(session, since + OWNER_SESSION_MAX_MS)).toBe(false);
  });
});

describe("owner sign in route", () => {
  it("signs the owner in as the owner persona with the owner flag", async () => {
    const res = await POST(form({ username: ` ${OWNER_ID.toUpperCase()} `, password: OWNER_PASSWORD }, fromNewAddress()));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(personaById(OWNER_PERSONA_ID)!.home);
    const session = readSession(cookieToken(res), SECRET);
    expect(session).toMatchObject({ personaId: OWNER_PERSONA_ID, role: "owner", owner: true });
    expect(OWNER_PERSONA_ID).toBe("owner");
    expect(session?.vid).toMatch(/^[a-z0-9]{24}$/);
    expect(isOwnerSession(session)).toBe(true);
  });

  it("refuses a wrong owner password with the usual message and counts it toward the limit", async () => {
    const headers = fromNewAddress();
    for (let i = 0; i < FAILED_SIGN_INS_PER_MINUTE; i++) {
      const res = await POST(form({ username: OWNER_ID, password: DEMO_PASSWORD }, headers));
      expect(res.headers.get("location")).toBe("/signin?error=credentials");
      expect(cookieToken(res)).toBeUndefined();
    }
    const blocked = await POST(form({ username: OWNER_ID, password: OWNER_PASSWORD }, headers));
    expect(blocked.headers.get("location")).toBe("/signin?error=rate");
  });

  it("answers a wrong owner password exactly like an unknown username when no demo password is set", async () => {
    vi.stubEnv("DEMO_PASSWORD", "");
    vi.stubEnv("NODE_ENV", "test");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const owner = await POST(form({ username: OWNER_ID, password: "wrong" }, fromNewAddress()));
    const unknown = await POST(form({ username: "nobody.here", password: "wrong" }, fromNewAddress()));
    expect(owner.status).toBe(unknown.status);
    expect(owner.headers.get("location")).toBe(unknown.headers.get("location"));
    const ownerJson = await POST(json({ username: OWNER_ID, password: "wrong" }));
    const unknownJson = await POST(json({ username: "nobody.here", password: "wrong" }));
    expect(ownerJson.status).toBe(unknownJson.status);
    expect(await ownerJson.json()).toEqual(await unknownJson.json());
  });

  it("treats the owner id as an unknown user when the owner path is off", async () => {
    vi.stubEnv("OWNER_PASSWORD", "");
    const res = await POST(form({ username: OWNER_ID, password: OWNER_PASSWORD }, fromNewAddress()));
    expect(res.headers.get("location")).toBe("/signin?error=credentials");
    expect(cookieToken(res)).toBeUndefined();
  });

  it("never gives the owner flag to a demo persona sign in or switch", async () => {
    const res = await POST(form({ personaId: "jordan", password: DEMO_PASSWORD }, fromNewAddress()));
    expect(readSession(cookieToken(res), SECRET)?.owner).toBeUndefined();
    const switched = await POST(form({ personaId: "jordan" }, withCookie(signSession("priya", SECRET))));
    expect(readSession(cookieToken(switched), SECRET)?.owner).toBeUndefined();
  });

  it("keeps the owner flag, its sign in time and the visitor record across a persona switch", async () => {
    const vid = "b".repeat(24);
    const since = Date.now() - 60_000;
    const res = await POST(form({ personaId: "priya" }, withCookie(ownerToken(since, vid))));
    const session = readSession(cookieToken(res), SECRET);
    expect(session).toMatchObject({ personaId: "priya", owner: true, vid, ownerSince: since });
    expect(isOwnerSession(session)).toBe(true);
  });

  it("never extends an owner session past its limit through persona switches", async () => {
    const since = Date.now() - OWNER_SESSION_MAX_MS + 60_000;
    const res = await POST(form({ personaId: "jordan" }, withCookie(ownerToken(since, "c".repeat(24), Date.now() - 1000))));
    const switched = readSession(cookieToken(res), SECRET)!;
    expect(switched.ownerSince).toBe(since);
    // The new cookie lasts its own 8 hours as a demo session, but the owner flag ends with the original limit.
    expect(switched.exp).toBeGreaterThan(since + OWNER_SESSION_MAX_MS);
    expect(isOwnerSession(switched, since + OWNER_SESSION_MAX_MS)).toBe(false);

    // A switch after the limit drops the owner parts altogether.
    const expiredSince = Date.now() - OWNER_SESSION_MAX_MS - 1000;
    const late = await POST(form({ personaId: "jordan" }, withCookie(ownerToken(expiredSince, "d".repeat(24), Date.now() - 1000))));
    expect(readSession(cookieToken(late), SECRET)?.owner).toBeUndefined();
  });

  it("ends the owner session on sign out, on this instance at once and on others through the record", async () => {
    const res = await POST(form({ username: OWNER_ID, password: OWNER_PASSWORD }, fromNewAddress()));
    const token = cookieToken(res)!;
    const session = readSession(token, SECRET)!;
    await vi.waitFor(async () => expect(await getMemoryStore().get(visitorSessionPath(session.vid!))).not.toBeNull());
    expect(await isOwnerSessionLive(session)).toBe(true);

    await DELETE(
      new NextRequest("http://localhost/api/internal/session", { method: "DELETE", headers: { host: "localhost", cookie: `${SESSION_COOKIE}=${token}` } }),
    );
    // A copy of the cookie is no longer a session at all: the owner persona exists only in a live owner session.
    expect(readSession(token, SECRET)).toBeNull();
    expect(await isOwnerSessionLive(session)).toBe(false);

    // Another instance (no local memory) learns it from the end time on the record.
    await vi.waitFor(async () =>
      expect((await getMemoryStore().get<{ endedAt?: string }>(visitorSessionPath(session.vid!)))?.endedAt).toBeTruthy(),
    );
    resetEnded();
    expect(await sessionEnded(session.vid!)).toBe(true);
    expect(await isOwnerSessionLive(session)).toBe(false);
  });

  it("ends the previous record when a new sign in replaces a signed in session", async () => {
    const res = await POST(form({ personaId: "marcus", password: DEMO_PASSWORD }, fromNewAddress()));
    const first = readSession(cookieToken(res), SECRET)!;
    await vi.waitFor(async () => expect(await getMemoryStore().get(visitorSessionPath(first.vid!))).not.toBeNull());
    const owner = await POST(form({ username: OWNER_ID, password: OWNER_PASSWORD }, withCookie(cookieToken(res)!)));
    expect(readSession(cookieToken(owner), SECRET)?.vid).not.toBe(first.vid);
    await vi.waitFor(async () =>
      expect((await getMemoryStore().get<{ endedAt?: string }>(visitorSessionPath(first.vid!)))?.endedAt).toBeTruthy(),
    );
  });
});

describe("owner only screens", () => {
  const notFoundDigest = async (fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (e) {
      return String((e as { digest?: string }).digest ?? "");
    }
    return "";
  };

  it("answer not found to everyone but the owner, the platform admin persona included", async () => {
    const owner = readSession(ownerToken(Date.now(), "e".repeat(24)), SECRET);
    expect(await notFoundDigest(() => assertOwner(null))).toMatch(/404/);
    expect(await notFoundDigest(() => assertOwner({}))).toMatch(/404/);
    expect(await notFoundDigest(() => assertOwner(readSession(signSession("jordan", SECRET), SECRET)))).toMatch(/404/);
    expect(await notFoundDigest(() => assertOwner({ owner: true }))).toMatch(/404/);
    expect(await notFoundDigest(() => assertOwner(owner))).toBe("");
    vi.stubEnv("OWNER_ID", "");
    expect(await notFoundDigest(() => assertOwner(owner))).toMatch(/404/);
  });

  it("are reached through the proxy only by a valid owner session; for others the address has no route", () => {
    const visit = (path: string, token: string) =>
      proxy(new NextRequest(`http://localhost${path}`, { headers: { cookie: `${SESSION_COOKIE}=${token}` } }));
    const rewrite = (res: Response) => res.headers.get("x-middleware-rewrite") ?? "";

    // Non owners pass through untouched, exactly as for an unknown address, so the app answers its own 404.
    for (const token of [signSession("jordan", SECRET), signSession("priya", SECRET)]) {
      const res = visit("/platform/visitors", token);
      const unknown = visit("/platform/no-such-screen", token);
      expect(rewrite(res)).toBe("");
      expect([...res.headers.keys()].sort()).toEqual([...unknown.headers.keys()].sort());
      // The internal path is not a way in either.
      expect(rewrite(visit(OWNER_ONLY_INTERNAL, token))).toContain("/platform/__not_found__");
    }

    // The owner is rewritten to the internal path that serves the screen.
    const issued = ownerToken(Date.now());
    expect(rewrite(visit("/platform/visitors", issued))).toContain(OWNER_ONLY_INTERNAL);
    expect(rewrite(visit(OWNER_ONLY_INTERNAL, issued))).toBe("");
    vi.stubEnv("OWNER_PASSWORD", "rotated");
    expect(rewrite(visit("/platform/visitors", issued))).toBe("");
  });
});

describe("the owner persona", () => {
  it("cannot be chosen or switched to through the sign in route", async () => {
    const chosen = await POST(form({ personaId: "owner", password: DEMO_PASSWORD }, fromNewAddress()));
    expect(cookieToken(chosen)).toBeUndefined();
    const switched = await POST(form({ personaId: "owner" }, withCookie(signSession("jordan", SECRET))));
    expect(cookieToken(switched)).toBeUndefined();
  });

  it("is a session only while it is a valid owner session", () => {
    const now = Date.now();
    const key = ownerBinding(SECRET)!;
    const valid = signSession("owner", SECRET, now, { owner: true, vid: "f".repeat(24), ownerKey: key, ownerSince: now });
    expect(readSession(valid, SECRET)).toMatchObject({ personaId: "owner", role: "owner" });
    expect(readSession(signSession("owner", SECRET, now), SECRET)).toBeNull();
    expect(readSession(signSession("owner", SECRET, now, { owner: true, ownerKey: key, ownerSince: now }), SECRET)).toBeNull();
    vi.stubEnv("OWNER_PASSWORD", "rotated");
    expect(readSession(valid, SECRET)).toBeNull();
  });
});
