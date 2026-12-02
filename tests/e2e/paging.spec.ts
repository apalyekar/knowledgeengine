import { expect, test, type Page } from "@playwright/test";
import { PLATFORM_COPY } from "../../lib/copy/platform";
import { PAGING } from "../../lib/copy/shell";
import { LIBRARY_SCREEN } from "../../lib/copy/studio";
import { TEST_PAGE_SIZE_COOKIE } from "../../lib/paging";
import initial from "../../seed/generated/initial.json";
import { enterDemoPassword } from "./demoPassword";

/**
 * List paging on one Studio list and one Platform list. The seed has few rows, so each test sets a small page
 * size with the test cookie the browser test server honours (lib/pageSize.ts) instead of adding rows. A dev
 * server you started yourself on port 3100 must have E2E_PAGE_SIZE_COOKIE=1, or the cookie is ignored and the
 * page counts here will not match.
 */

async function signInAs(page: Page, personaId: string) {
  await page.goto("/signin");
  await enterDemoPassword(page);
  await page.getByTestId(`persona-${personaId}`).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/signin"));
}

async function usePageSize(page: Page, baseURL: string | undefined, size: number) {
  await page.context().addCookies([{ name: TEST_PAGE_SIZE_COOKIE, value: String(size), url: baseURL! }]);
}

const pageOf = (page: number) => new RegExp(`^Page ${page} of \\d+, showing `);

test("Studio library: page 2 from the address, the back button keeps the place, a filter starts at page 1", async ({ page, baseURL }) => {
  await signInAs(page, "priya");
  await usePageSize(page, baseURL, 5);

  await page.goto("/studio/library");
  const nav = page.getByRole("navigation", { name: PAGING.label(LIBRARY_SCREEN.title) });
  await expect(nav.getByTestId("pagination-status")).toHaveText(pageOf(1));
  const firstOnPage1 = await page.getByTestId("library-row").first().textContent();

  await page.goto("/studio/library?page=2");
  await expect(nav.getByTestId("pagination-status")).toHaveText(pageOf(2));
  await expect(page.getByTestId("library-row")).toHaveCount(5);
  await expect(page.getByTestId("library-row").first()).not.toHaveText(firstOnPage1!);
  await expect(nav.getByRole("link", { name: PAGING.page(2) })).toHaveAttribute("aria-current", "page");

  // Keyboard: the Next link is reachable and works with Enter.
  await nav.getByRole("link", { name: PAGING.nextPage }).press("Enter");
  await expect(page).toHaveURL(/\/studio\/library\?page=3$/, { timeout: 15_000 });
  await expect(nav.getByTestId("pagination-status")).toHaveText(pageOf(3));

  await page.goBack();
  await expect(page).toHaveURL(/\/studio\/library\?page=2$/, { timeout: 15_000 });
  await expect(nav.getByTestId("pagination-status")).toHaveText(pageOf(2));

  // Applying a filter starts again at page 1, and paging then keeps the filter.
  await page.getByLabel(LIBRARY_SCREEN.typeLabel, { exact: true }).selectOption("task");
  await page.getByRole("button", { name: LIBRARY_SCREEN.apply }).click();
  await expect(page).toHaveURL(/type=task/, { timeout: 15_000 });
  expect(new URL(page.url()).searchParams.get("page")).toBeNull();
  await expect(nav.getByTestId("pagination-status")).toHaveText(pageOf(1));
  await nav.getByRole("link", { name: PAGING.nextPage }).click();
  await expect(page).toHaveURL(/type=task.*page=2/, { timeout: 15_000 });
  await expect(page.getByTestId("library-row").first()).toBeVisible();
});

test("Platform audit: page 2 from the address, the back button keeps the place, a filter starts at page 1", async ({ page, baseURL }) => {
  await signInAs(page, "jordan");
  await usePageSize(page, baseURL, 2);
  // The seed's sample History events, then four from this test: three keys created and one revoked.
  const seeded = Object.keys((initial as unknown as { docs: Record<string, unknown> }).docs).filter((k) => k.startsWith("audit/")).length;
  const total = seeded + 4;
  const pages = Math.ceil(total / 2);
  const ids: string[] = [];
  for (const name of ["Paging one", "Paging two", "Paging three"]) {
    const res = await page.request.post("/api/internal/keys", { data: { name, channel: "external" }, headers: { origin: baseURL! } });
    expect(res.status()).toBe(201);
    ids.push(((await res.json()) as { id: string }).id);
  }
  expect((await page.request.post(`/api/internal/keys/${ids[0]}/revoke`, { headers: { origin: baseURL! } })).ok()).toBe(true);

  await page.goto("/platform/audit?page=2");
  const nav = page.getByRole("navigation", { name: PAGING.label(PLATFORM_COPY.audit.title) });
  await expect(nav.getByTestId("pagination-status")).toHaveText(PAGING.status(2, pages, 3, 4, total));
  await expect(page.getByTestId("audit-row")).toHaveCount(2);
  await expect(nav.getByRole("link", { name: PAGING.page(2) })).toHaveAttribute("aria-current", "page");

  await nav.getByRole("link", { name: PAGING.previousPage }).click();
  await expect(page).toHaveURL(/\/platform\/audit$/, { timeout: 15_000 });
  // Newest first: the revoke is the first row of page 1.
  await expect(page.getByTestId("audit-row").first()).toHaveAttribute("data-action", "api_key_revoked");
  await page.goBack();
  await expect(page).toHaveURL(/\/platform\/audit\?page=2$/, { timeout: 15_000 });
  await expect(nav.getByTestId("pagination-status")).toHaveText(PAGING.status(2, pages, 3, 4, total));

  await page.getByLabel(PLATFORM_COPY.audit.action, { exact: true }).selectOption("api_key_created");
  // Right after Back the page can still be settling on a busy machine, so a lost click is tried again.
  await expect(async () => {
    await page.getByRole("button", { name: PLATFORM_COPY.audit.apply }).click();
    await expect(page).toHaveURL(/action=api_key_created/, { timeout: 5_000 });
  }).toPass({ timeout: 20_000 });
  expect(new URL(page.url()).searchParams.get("page")).toBeNull();
  await expect(nav.getByTestId("pagination-status")).toHaveText("Page 1 of 2, showing 1 to 2 of 3");
  await nav.getByRole("link", { name: PAGING.nextPage }).click();
  await expect(page).toHaveURL(/action=api_key_created&page=2$/, { timeout: 15_000 });
  await expect(page.getByTestId("audit-row")).toHaveCount(1);
  await expect(page.getByTestId("audit-row")).toHaveAttribute("data-action", "api_key_created");
});
