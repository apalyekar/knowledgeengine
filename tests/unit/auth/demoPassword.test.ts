import { NextRequest } from "next/server";
import { checkDemoPassword, getDemoPassword, resetDemoPasswordWarning, signInMode } from "@/lib/auth/demoPassword";
import { SESSION_COOKIE, signSession } from "@/lib/auth/session";
import { SESSION_ERRORS } from "@/lib/copy/shell";
import { resetRateLimits } from "@/lib/workspace/rateLimit";
import { FAILED_SIGN_INS_PER_MINUTE, POST } from "@/app/api/internal/session/route";
import { register } from "@/instrumentation";

/** TEST ONLY value; no real password is ever committed. */
const PASSWORD = "unit test demo password";
const SECRET = "demo password route secret";

function form(fields: Record<string, string>, headers: Record<string, string> = {}): NextRequest {
  const body = new URLSearchParams(fields).toString();
  return new NextRequest("http://localhost/api/internal/session", {
    method: "POST",
    headers: { host: "localhost", "content-type": "application/x-www-form-urlencoded", ...headers },
    body,
  });
}

function json(fields: Record<string, string>, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest("http://localhost/api/internal/session", {
    method: "POST",
    headers: { host: "localhost", "content-type": "application/json", ...headers },
    body: JSON.stringify(fields),
  });
}

const location = (res: Response) => res.headers.get("location");
const sessionSet = (res: Response) => (res.headers.get("set-cookie") ?? "").includes(`${SESSION_COOKIE}=`);

let address = 0;
/** A fresh forwarded address per test, so the failed try limit of one test never affects another. */
const fromNewAddress = () => ({ "x-forwarded-for": `203.0.113.${++address}` });

beforeEach(() => {
  vi.stubEnv("SESSION_SECRET", SECRET);
  vi.stubEnv("DEMO_PASSWORD", PASSWORD);
  resetRateLimits();
  resetDemoPasswordWarning();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("demo password check", () => {
  it("accepts only the configured password", () => {
    expect(checkDemoPassword(PASSWORD)).toBe(true);
    for (const wrong of ["", undefined, null, "unit test demo passwor", `${PASSWORD} `, PASSWORD.toUpperCase()]) {
      expect(checkDemoPassword(wrong)).toBe(false);
    }
  });

  it("needs no password in development when none is set, and says so on the sign in page", () => {
    vi.stubEnv("DEMO_PASSWORD", "");
    vi.stubEnv("NODE_ENV", "development");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(getDemoPassword()).toBeNull();
    expect(checkDemoPassword(undefined)).toBe(true);
    expect(signInMode()).toEqual({ passwordRequired: false });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("requires the password field when one is set", () => {
    expect(signInMode()).toEqual({ passwordRequired: true });
  });

  it("refuses to run in production without DEMO_PASSWORD, including at startup", async () => {
    vi.stubEnv("DEMO_PASSWORD", "");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("API_KEY_PEPPER", "pepper for the startup check");
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    vi.stubEnv("NEXT_PHASE", "");
    expect(() => getDemoPassword()).toThrow(/DEMO_PASSWORD/);
    await expect(register()).rejects.toThrow(/DEMO_PASSWORD/);
  });
});

describe("session route with a demo password", () => {
  it("signs in with the right password, typed username or quick button", async () => {
    const typed = await POST(form({ username: "priya.author", password: PASSWORD }, fromNewAddress()));
    expect(typed.status).toBe(303);
    expect(location(typed)).toBe("/studio/sources");
    expect(sessionSet(typed)).toBe(true);
    const quick = await POST(form({ personaId: "jordan", password: PASSWORD }, fromNewAddress()));
    expect(location(quick)).toBe("/platform/overview");
  });

  it("refuses a wrong password with the one calm message and no session", async () => {
    const res = await POST(form({ username: "priya.author", password: "wrong" }, fromNewAddress()));
    expect(location(res)).toBe("/signin?error=credentials");
    expect(sessionSet(res)).toBe(false);
  });

  it("refuses a missing password, for a typed username, a quick button and JSON alike", async () => {
    expect(location(await POST(form({ username: "priya.author" }, fromNewAddress())))).toBe("/signin?error=credentials");
    expect(location(await POST(form({ personaId: "priya" }, fromNewAddress())))).toBe("/signin?error=credentials");
    const res = await POST(json({ personaId: "priya" }, fromNewAddress()));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: SESSION_ERRORS.badCredentials });
  });

  it("never tells whether a username exists", async () => {
    const unknownRight = await POST(form({ username: "nobody", password: PASSWORD }, fromNewAddress()));
    const knownWrong = await POST(form({ username: "priya.author", password: "wrong" }, fromNewAddress()));
    expect(location(unknownRight)).toBe(location(knownWrong));
    const a = await POST(json({ username: "nobody", password: PASSWORD }, fromNewAddress()));
    const b = await POST(json({ username: "priya.author", password: "wrong" }, fromNewAddress()));
    expect([a.status, await a.json()]).toEqual([b.status, await b.json()]);
  });

  it("lets someone already signed in switch persona without the password", async () => {
    const res = await POST(json({ personaId: "priya" }, { ...fromNewAddress(), cookie: `${SESSION_COOKIE}=${signSession("jordan", SECRET)}` }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ home: "/studio/sources" });
  });

  it("limits failed tries per address (last forwarded entry) and still lets other addresses in", async () => {
    const headers = { "x-forwarded-for": "10.1.1.1, 198.51.100.20" };
    for (let i = 0; i < FAILED_SIGN_INS_PER_MINUTE; i++) {
      expect(location(await POST(form({ username: "priya.author", password: "wrong" }, headers)))).toBe("/signin?error=credentials");
    }
    const blocked = await POST(form({ username: "priya.author", password: PASSWORD }, { "x-forwarded-for": "10.9.9.9, 198.51.100.20" }));
    expect(location(blocked)).toBe("/signin?error=rate");
    expect(blocked.headers.get("retry-after")).toMatch(/^\d+$/);
    const blockedJson = await POST(json({ username: "priya.author", password: PASSWORD }, headers));
    expect(blockedJson.status).toBe(429);
    expect(location(await POST(form({ username: "priya.author", password: PASSWORD }, fromNewAddress())))).toBe("/studio/sources");
  });

  it("does not count successful sign ins toward the limit", async () => {
    const headers = fromNewAddress();
    for (let i = 0; i < FAILED_SIGN_INS_PER_MINUTE + 5; i++) {
      expect(location(await POST(form({ personaId: "sam", password: PASSWORD }, headers)))).toBe("/advocate");
    }
  });

  it("never logs the password or the username", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await POST(form({ username: "priya.author", password: "a wrong secret" }, fromNewAddress()));
    const logged = warn.mock.calls.flat().join(" ");
    expect(logged).toContain("sign_in_refused");
    expect(logged).not.toMatch(/a wrong secret|priya|203\.0\.113/);
  });
});

describe("session route without a demo password (development)", () => {
  it("signs in with no password and keeps the unknown user message", async () => {
    vi.stubEnv("DEMO_PASSWORD", "");
    vi.stubEnv("NODE_ENV", "development");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(location(await POST(form({ personaId: "priya" }, fromNewAddress())))).toBe("/studio/sources");
    expect(location(await POST(form({ username: "nobody" }, fromNewAddress())))).toBe("/signin?error=unknown");
  });
});
