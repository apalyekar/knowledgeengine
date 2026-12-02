import { SESSION_TTL_MS, readSession, signSession } from "@/lib/auth/session";
import { getSessionSecret, resetSessionSecretWarning } from "@/lib/auth/secret";

const SECRET = "test secret value for unit tests only";
const NOW = 1_800_000_000_000;

function b64url(value: string): string {
  return Buffer.from(value, "utf8").toString("base64url");
}

describe("signSession and readSession", () => {
  it("round trips a signed token", () => {
    const token = signSession("priya", SECRET, NOW);
    expect(readSession(token, SECRET, NOW + 1000)).toEqual({
      personaId: "priya",
      role: "author",
      exp: NOW + SESSION_TTL_MS,
    });
  });

  it("expires after 8 hours", () => {
    expect(SESSION_TTL_MS).toBe(8 * 60 * 60 * 1000);
    const token = signSession("marcus", SECRET, NOW);
    expect(readSession(token, SECRET, NOW + SESSION_TTL_MS - 1000)?.personaId).toBe("marcus");
    expect(readSession(token, SECRET, NOW + SESSION_TTL_MS + 1000)).toBeNull();
  });

  it("rejects a tampered payload", () => {
    const token = signSession("alex", SECRET, NOW);
    const [, sig] = token.split(".");
    const forged = `${b64url(JSON.stringify({ personaId: "jordan", exp: NOW + SESSION_TTL_MS }))}.${sig}`;
    expect(readSession(forged, SECRET, NOW)).toBeNull();
  });

  it("rejects a token signed with another secret", () => {
    const token = signSession("alex", "another secret", NOW);
    expect(readSession(token, SECRET, NOW)).toBeNull();
  });

  it("rejects a tampered signature", () => {
    const token = signSession("alex", SECRET, NOW);
    const flipped = token.slice(0, -1) + (token.endsWith("A") ? "B" : "A");
    expect(readSession(flipped, SECRET, NOW)).toBeNull();
  });

  it("rejects garbage and missing tokens", () => {
    for (const value of ["garbage", "", ".", "a.b.c", "%%%.%%%", `${b64url("not json")}.abc`]) {
      expect(readSession(value, SECRET, NOW)).toBeNull();
    }
    expect(readSession(undefined, SECRET, NOW)).toBeNull();
  });

  it("rejects a validly signed token for an unknown persona", () => {
    const token = signSession("nobody", SECRET, NOW);
    expect(readSession(token, SECRET, NOW)).toBeNull();
  });

  it("refuses to sign with an empty secret", () => {
    expect(() => signSession("priya", "", NOW)).toThrow();
    expect(readSession(signSession("priya", SECRET, NOW), "", NOW)).toBeNull();
  });
});

describe("getSessionSecret", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    resetSessionSecretWarning();
  });

  it("uses SESSION_SECRET when set", () => {
    vi.stubEnv("SESSION_SECRET", "from env");
    expect(getSessionSecret()).toBe("from env");
  });

  it("falls back to a development constant with one warning outside production", () => {
    vi.stubEnv("SESSION_SECRET", "");
    vi.stubEnv("NODE_ENV", "development");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const first = getSessionSecret();
    const second = getSessionSecret();
    expect(first).toBe(second);
    expect(first.length).toBeGreaterThanOrEqual(32);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("throws in production when SESSION_SECRET is missing", () => {
    vi.stubEnv("SESSION_SECRET", "");
    vi.stubEnv("NODE_ENV", "production");
    expect(() => getSessionSecret()).toThrow(/SESSION_SECRET/);
  });
});
