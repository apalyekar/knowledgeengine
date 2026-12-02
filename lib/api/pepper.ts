/**
 * Development and test fallback only. Production refuses to start without API_KEY_PEPPER (instrumentation.ts),
 * so this value can never hash a production key.
 */
const DEV_ONLY_API_KEY_PEPPER = "answer engine local development api key pepper, not for production";

let warned = false;

/** The pepper mixed into every stored key hash. Secret Manager provides it in production. */
export function getApiKeyPepper(): string {
  const fromEnv = process.env.API_KEY_PEPPER;
  if (fromEnv) return fromEnv;
  if (process.env.NODE_ENV === "production") {
    throw new Error("API_KEY_PEPPER must be set in production.");
  }
  if (!warned) {
    warned = true;
    console.warn("API_KEY_PEPPER is not set. Using the development fallback pepper.");
  }
  return DEV_ONLY_API_KEY_PEPPER;
}

/** Test helper so each test can observe the one time warning. */
export function resetApiKeyPepperWarning(): void {
  warned = false;
}
