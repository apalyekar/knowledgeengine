import { defineConfig } from "@playwright/test";
import { E2E_DEMO_PASSWORD } from "./tests/e2e/demoPassword";
import { E2E_OWNER_ID, E2E_OWNER_PASSWORD } from "./tests/e2e/owner";

/**
 * Browser tests run their own dev server on port 3100, with its own build folder, so they never reuse or
 * collide with a developer's server on 3000. It runs with the in memory store, fake AI and
 * E2E_FAKE_SCRIPTS=1, which lets a test script the fake model for its own workspace
 * (lib/ai/fakeScript.ts). Set BASE_URL to test a server you started yourself with the same variables.
 */
const PORT = 3100;
const baseURL = process.env.BASE_URL ?? `http://localhost:${PORT}`;

export default defineConfig({
  testDir: "tests/e2e",
  use: { baseURL },
  webServer: process.env.BASE_URL
    ? undefined
    : {
        command: `npx next dev --port ${PORT}`,
        url: baseURL,
        reuseExistingServer: true,
        timeout: 180_000,
        // DEMO_PASSWORD, OWNER_ID and OWNER_PASSWORD here are test only values, so sign in works as on the public
        // deploy. IP_LOOKUP=fake gives every sign in a made up location without any network call.
        env: {
          STORE: "memory",
          AI: "fake",
          E2E_FAKE_SCRIPTS: "1",
          // Lets a browser test page short seeded lists with a test page size cookie (lib/pageSize.ts).
          E2E_PAGE_SIZE_COOKIE: "1",
          NEXT_DIST_DIR: ".next/e2e",
          DEMO_PASSWORD: E2E_DEMO_PASSWORD,
          OWNER_ID: E2E_OWNER_ID,
          OWNER_PASSWORD: E2E_OWNER_PASSWORD,
          IP_LOOKUP: "fake",
        },
      },
});
