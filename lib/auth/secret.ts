/**
 * Development and test fallback only. Production refuses to start without SESSION_SECRET,
 * so this value can never sign a production session.
 */
const DEV_ONLY_SESSION_SECRET = "answer engine local development session secret, not for production";

let warned = false;

export function getSessionSecret(): string {
  const fromEnv = process.env.SESSION_SECRET;
  if (fromEnv) return fromEnv;
  if (process.env.NODE_ENV === "production") {
    throw new Error("SESSION_SECRET must be set in production.");
  }
  if (!warned) {
    warned = true;
    console.warn("SESSION_SECRET is not set. Using the development fallback secret.");
  }
  return DEV_ONLY_SESSION_SECRET;
}

/** Test helper so each test can observe the one time warning. */
export function resetSessionSecretWarning(): void {
  warned = false;
}
