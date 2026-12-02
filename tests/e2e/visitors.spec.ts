import { expect, test, type Page } from "@playwright/test";
import { NAV } from "../../lib/copy/shell";
import { NAV_GROUPS } from "../../lib/nav";
import { VISITORS_COPY } from "../../lib/copy/visitors";
import { E2E_DEMO_PASSWORD, enterDemoPassword } from "./demoPassword";
import { E2E_OWNER_ID, E2E_OWNER_PASSWORD } from "./owner";

/**
 * The owner only Visitors screen. The test server runs with made up OWNER_ID and OWNER_PASSWORD values and
 * IP_LOOKUP=fake (playwright.config.ts), so no location lookup reaches the network.
 */

const BASE = process.env.BASE_URL ?? "http://localhost:3100";
/** FAKE_LOCATION in lib/visitors/locate.ts (a server only module, so not imported here). */
const FAKE_CITY = "Testville";

async function formReady(page: Page) {
  await page.goto("/signin");
  await expect(page.getByTestId("signin-form")).toHaveAttribute("data-ready", "true");
}

async function signInAsOwner(page: Page) {
  await formReady(page);
  await page.getByLabel("Username").fill(` ${E2E_OWNER_ID.toUpperCase()} `);
  await page.getByLabel("Demo password").fill(E2E_OWNER_PASSWORD);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page).toHaveURL(new URL("/platform/overview", BASE).toString());
}

async function signInAs(page: Page, personaId: string) {
  await formReady(page);
  await enterDemoPassword(page);
  await page.getByTestId(`persona-${personaId}`).click();
}

const nav = (page: Page) => page.getByRole("navigation", { name: NAV.label });

// A deployed server has the real owner sign in, which these made up values do not match.
test.skip(Boolean(process.env.BASE_URL), "needs the browser test server's made up owner sign in");

test("the owner signs in and sees their own session in Visitors", async ({ page }) => {
  await signInAsOwner(page);
  await expect(page.getByTestId("persona-menu")).toContainText("Owner");
  // The owner has every screen (owner decision 2026-12-01), Visitors included.
  await expect(nav(page).getByRole("link")).toHaveText(NAV_GROUPS.flatMap((g) => g.items.map((i) => NAV.items[i.key])));
  await nav(page).getByRole("link", { name: NAV.items.visitors }).click();
  await expect(page).toHaveURL(new URL("/platform/visitors", BASE).toString());
  await expect(page.getByRole("heading", { level: 1, name: VISITORS_COPY.title })).toBeVisible();

  const own = page.locator('[data-testid="visitor-row"][data-owner="true"]').first();
  await expect(own).toBeVisible();
  await expect(own).toContainText("Owner");
  await expect(own).toContainText(VISITORS_COPY.active);
  await expect(own).toContainText(FAKE_CITY);
  // The owner id is never shown, even to the owner.
  await expect(page.getByText(E2E_OWNER_ID, { exact: false })).toHaveCount(0);
  await expect(page.getByTestId("top-locations")).toContainText(FAKE_CITY);

  // Hide my own sessions leaves out every owner row.
  await page.getByLabel(VISITORS_COPY.hideOwn).check();
  await page.getByRole("button", { name: VISITORS_COPY.apply }).click();
  await expect(page).toHaveURL(/own=hide/);
  await expect(page.locator('[data-testid="visitor-row"][data-owner="true"]')).toHaveCount(0);
});

test("after the owner signs out, a copy of the owner cookie no longer signs anyone in", async ({ page }) => {
  await signInAsOwner(page);
  const copied = await page.context().cookies();
  await expect(page.getByTestId("persona-menu")).toHaveAttribute("data-ready", "true", { timeout: 15_000 });
  await expect(page.getByTestId("help-menu")).toHaveAttribute("data-ready", "true", { timeout: 15_000 });
  await page.getByTestId("persona-menu").click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL(new URL("/signin", BASE).toString(), { timeout: 15_000 });

  // The owner persona exists only in a live owner session, so the copied cookie is no session at all.
  await page.context().addCookies(copied);
  for (const path of ["/platform/overview", "/platform/visitors"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/signin(\?|$)/);
  }
  await expect(page.getByRole("heading", { name: VISITORS_COPY.title })).toHaveCount(0);
});

test("a wrong owner password is refused like any other mistake", async ({ page }) => {
  await formReady(page);
  await page.getByLabel("Username").fill(E2E_OWNER_ID);
  await page.getByLabel("Demo password").fill(E2E_DEMO_PASSWORD);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page).toHaveURL(/\/signin\?error=credentials$/);
});

test("Jordan without the owner flag sees no Visitors item and gets not found", async ({ page }) => {
  await signInAs(page, "jordan");
  await expect(page).toHaveURL(new URL("/platform/overview", BASE).toString());
  await expect(nav(page).getByRole("link", { name: NAV.items.audit })).toBeVisible();
  await expect(nav(page).getByRole("link", { name: NAV.items.visitors })).toHaveCount(0);

  // A real 404, the same as an address no screen serves: same status, same headers (apart from per response
  // ones), for a page load and for a client navigation (RSC) request alike.
  const perResponse = new Set(["date", "connection", "keep-alive", "transfer-encoding", "content-length", "etag", "set-cookie"]);
  const shape = (headers: Record<string, string>) =>
    Object.fromEntries(Object.entries(headers).filter(([k]) => !perResponse.has(k)).sort(([a], [b]) => a.localeCompare(b)));
  const variants: Record<string, string>[] = [{}, { RSC: "1" }];
  for (const extra of variants) {
    const visitors = await page.request.get("/platform/visitors", { headers: extra });
    const unknown = await page.request.get("/platform/no-such-screen", { headers: extra });
    expect(visitors.status()).toBe(404);
    expect(unknown.status()).toBe(404);
    expect(shape(visitors.headers())).toEqual(shape(unknown.headers()));
    expect(JSON.stringify(visitors.headers())).not.toMatch(/__not_found__|visitor/);
  }

  const response = await page.goto("/platform/visitors");
  expect(response?.status()).toBe(404);
  await expect(page.getByText("This page could not be found.")).toBeVisible();
  await expect(page.getByRole("heading", { name: VISITORS_COPY.title })).toHaveCount(0);
  await expect(page).not.toHaveTitle(new RegExp(VISITORS_COPY.title));
});

test.describe("sign out", () => {
  // A time zone no other test uses, so this visitor's row is easy to find among everyone else's.
  test.use({ timezoneId: "Pacific/Chatham" });

  test("sets the end time shown to the owner", async ({ page, browser }) => {
    await signInAs(page, "priya");
    await expect(page).toHaveURL(new URL("/studio/sources", BASE).toString());
    // Header menus respond only after hydration; under a full parallel run that can take a while.
    await expect(page.getByTestId("persona-menu")).toHaveAttribute("data-ready", "true", { timeout: 15_000 });
    await expect(page.getByTestId("help-menu")).toHaveAttribute("data-ready", "true", { timeout: 15_000 });
    await page.getByTestId("persona-menu").click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await expect(page).toHaveURL(new URL("/signin", BASE).toString(), { timeout: 15_000 });

    const ownerContext = await browser.newContext({ timezoneId: "UTC" });
    const owner = await ownerContext.newPage();
    try {
      await signInAsOwner(owner);
      const row = owner.locator('[data-testid="visitor-row"]').filter({ hasText: "Pacific/Chatham" }).filter({ hasText: "priya.author" }).first();
      await expect(async () => {
        await owner.goto("/platform/visitors?own=hide");
        await expect(row).toHaveAttribute("data-status", "signedOut", { timeout: 1000 });
      }).toPass({ timeout: 20_000 });
      await expect(row).toContainText(VISITORS_COPY.signedOut);
      await expect(row).toContainText("Their time:");
    } finally {
      await ownerContext.close();
    }
  });
});
