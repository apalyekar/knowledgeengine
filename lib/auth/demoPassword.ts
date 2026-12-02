import { createHash, timingSafeEqual } from "node:crypto";

/**
 * The shared demo password (owner request): every sign in on the public deploy needs it. Secret Manager provides
 * DEMO_PASSWORD in production, and production refuses to start without it (instrumentation.ts). In development
 * and tests without it, no password is needed and the sign in page says so. The password is never stored or
 * logged, and no value is committed to the repo.
 */

let warned = false;

/** The configured password, or null when none is needed (development and tests only). Throws in production. */
export function getDemoPassword(): string | null {
  const fromEnv = process.env.DEMO_PASSWORD;
  if (fromEnv) return fromEnv;
  if (process.env.NODE_ENV === "production") {
    throw new Error("DEMO_PASSWORD must be set in production.");
  }
  if (!warned) {
    warned = true;
    console.warn("DEMO_PASSWORD is not set. Sign in needs no password in this development server.");
  }
  return null;
}

/** What the sign in page shows: whether the password field is needed. */
export function signInMode(): { passwordRequired: boolean } {
  return { passwordRequired: getDemoPassword() !== null };
}

const digest = (value: string) => createHash("sha256").update(value, "utf8").digest();

/**
 * Whether a submitted password is right. Compares SHA 256 digests in constant time, so neither the time taken nor
 * the length of the submitted value tells anything about the real password. True when no password is configured.
 */
export function checkDemoPassword(submitted: string | undefined | null): boolean {
  const expected = getDemoPassword();
  if (expected === null) return true;
  // Always compare, even for a missing value, so a missing and a wrong password take the same path.
  const ok = timingSafeEqual(digest(submitted ?? ""), digest(expected));
  return ok && typeof submitted === "string" && submitted.length > 0;
}

/** Test helper so each test can observe the one time warning. */
export function resetDemoPasswordWarning(): void {
  warned = false;
}
