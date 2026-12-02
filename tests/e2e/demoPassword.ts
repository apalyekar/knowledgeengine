import type { Page } from "@playwright/test";

/**
 * TEST ONLY. The demo password the browser test server runs with (playwright.config.ts). It protects nothing:
 * the real password lives only in Secret Manager as DEMO_PASSWORD and is never committed.
 */
export const E2E_DEMO_PASSWORD = "test only demo password, not a secret";

/** Types the demo password on the sign in page, when the server asks for one. */
export async function enterDemoPassword(page: Page): Promise<void> {
  const field = page.getByLabel("Demo password");
  if (await field.count()) await field.fill(E2E_DEMO_PASSWORD);
}
