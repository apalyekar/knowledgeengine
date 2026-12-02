import { HttpError, requireAction, requireSession, setOnDenied } from "@/lib/auth/guard";
import { SESSION_COOKIE, signSession } from "@/lib/auth/session";

const SECRET = "guard test secret";

function requestWith(token?: string) {
  return {
    cookies: {
      get: (name: string) => (name === SESSION_COOKIE && token !== undefined ? { name, value: token } : undefined),
    },
  };
}

describe("requireSession", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("returns the session for a valid cookie", () => {
    vi.stubEnv("SESSION_SECRET", SECRET);
    const session = requireSession(requestWith(signSession("dana", SECRET)));
    expect(session.personaId).toBe("dana");
    expect(session.role).toBe("legal");
  });

  it("throws 401 for a missing or corrupted cookie", () => {
    vi.stubEnv("SESSION_SECRET", SECRET);
    for (const token of [undefined, "corrupted", signSession("dana", "other")]) {
      try {
        requireSession(requestWith(token));
        expect.unreachable();
      } catch (error) {
        expect(error).toBeInstanceOf(HttpError);
        expect((error as HttpError).status).toBe(401);
        expect((error as HttpError).message).toBe("Please sign in again.");
      }
    }
  });
});

describe("requireAction", () => {
  afterEach(() => setOnDenied(undefined));

  it("allows a permitted action", () => {
    expect(() => requireAction({ personaId: "lena", role: "clinical", exp: 0 }, "approveClinical")).not.toThrow();
  });

  it("throws 403 and calls the denied hook", () => {
    const hook = vi.fn();
    setOnDenied(hook);
    const session = { personaId: "marcus", role: "reviewer" as const, exp: 0 };
    try {
      requireAction(session, "approveLegal");
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(HttpError);
      expect((error as HttpError).status).toBe(403);
    }
    expect(hook).toHaveBeenCalledWith(session, "approveLegal");
  });
});
