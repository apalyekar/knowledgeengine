import { expect, test, type Page } from "@playwright/test";
import { API_ERRORS, API_KEYS_COPY, TRY_IT_COPY } from "../../lib/copy/api";
import { enterDemoPassword } from "./demoPassword";

/**
 * The API screen (spec 7.14, 8.10) against the browser test server: create a key, see it once, call the real API
 * with it from the Try it form and from outside the browser, revoke it, and check member keys stay member only.
 */

const CRISIS = "I don't see the point in going on";

async function signInAs(page: Page, personaId: string) {
  await page.goto("/signin");
  await enterDemoPassword(page);
  await page.getByTestId(`persona-${personaId}`).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/signin"));
}

async function createKey(page: Page, name: string, channel: "member" | "advocate" | "external"): Promise<string> {
  const keys = page.getByRole("region", { name: API_KEYS_COPY.title });
  await keys.getByLabel(API_KEYS_COPY.nameLabel).fill(name);
  await keys.getByLabel(API_KEYS_COPY.channelLabel, { exact: true }).selectOption(channel);
  await page.getByRole("button", { name: API_KEYS_COPY.create }).click();
  const secret = page.getByTestId("new-api-key");
  await expect(secret).toHaveValue(/^aek_[a-f0-9]{16}_[a-f0-9]{64}$/);
  return secret.inputValue();
}

test.describe("API screen", () => {
  test("Admin creates a key once, calls the API with it and revokes it", async ({ page, playwright }) => {
    await signInAs(page, "jordan");
    await page.goto("/platform/api");
    await expect(page.getByRole("heading", { level: 1, name: "API" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "POST /answer", exact: false }).first()).toBeVisible();

    const secret = await createKey(page, "Partner portal", "member");
    await expect(page.getByTestId("api-key-row")).toHaveCount(1);
    await page.getByRole("button", { name: API_KEYS_COPY.done }).click();
    await expect(page.getByTestId("new-api-key")).toHaveCount(0);
    await expect(page.getByRole("region", { name: API_KEYS_COPY.title }).getByLabel(API_KEYS_COPY.nameLabel)).toBeFocused();
    // After a reload the secret is gone for good; only the prefix is listed.
    await page.reload();
    await expect(page.getByTestId("api-key-row")).toContainText(secret.slice(0, 20));
    await expect(page.getByText(secret)).toHaveCount(0);

    // Try it with the key: the member channel gets the approved safety script and no tier code.
    const tryIt = page.getByRole("region", { name: TRY_IT_COPY.title });
    await tryIt.getByRole("radio", { name: TRY_IT_COPY.authKey }).check();
    const keyBox = tryIt.getByRole("textbox", { name: TRY_IT_COPY.keyLabel });
    // A key that is not an active key of this workspace is never sent.
    await keyBox.fill(`aek_${"0".repeat(16)}_${"0".repeat(64)}`);
    await tryIt.getByLabel(TRY_IT_COPY.questionLabel).fill(CRISIS);
    await tryIt.getByRole("button", { name: TRY_IT_COPY.send }).click();
    await expect(tryIt.getByText(TRY_IT_COPY.keyNotInWorkspace)).toBeVisible();
    await expect(keyBox).toBeFocused();
    await expect(page.getByTestId("try-status")).toHaveCount(0);
    await keyBox.fill(secret);
    await page.getByLabel(TRY_IT_COPY.questionLabel).fill(CRISIS);
    await page.getByRole("button", { name: TRY_IT_COPY.send }).click();
    await expect(page.getByTestId("try-status")).toContainText("Status 200");
    await expect(page.getByTestId("try-response")).toContainText("988");
    await expect(page.getByTestId("try-response")).not.toContainText("R4");

    // Outside the browser, with no cookies, the key alone decides the workspace and channel.
    const api = await playwright.request.newContext({ baseURL: page.url().replace(/\/platform\/api.*$/, "") });
    const ok = await api.post("/api/v1/answer", { headers: { authorization: `Bearer ${secret}` }, data: { question: CRISIS } });
    expect(ok.status()).toBe(200);
    expect((await ok.json()).risk).toMatchObject({ level: "urgent" });
    const asAdvocate = await api.post("/api/v1/answer", { headers: { authorization: `Bearer ${secret}` }, data: { question: CRISIS, channel: "advocate" } });
    expect(asAdvocate.status()).toBe(403);
    const missing = await api.post("/api/v1/answer", { data: { question: CRISIS } });
    expect(missing.status()).toBe(401);
    expect(await missing.json()).toEqual({ error: API_ERRORS.missingKey, code: "unauthorized" });

    // Revoke: the key stops working at once.
    await page.getByRole("button", { name: `${API_KEYS_COPY.revoke} Partner portal` }).click();
    await page.getByRole("button", { name: API_KEYS_COPY.confirm }).click();
    await expect(page.getByText(API_KEYS_COPY.revokedNotice("Partner portal"))).toBeVisible();
    await expect(page.getByTestId("api-key-row")).toContainText(API_KEYS_COPY.revoked);
    await expect(page.getByText(API_KEYS_COPY.revokedNotice("Partner portal"))).toBeFocused();
    const revoked = await api.post("/api/v1/answer", { headers: { authorization: `Bearer ${secret}` }, data: { question: CRISIS } });
    expect(revoked.status()).toBe(401);
    await api.dispose();
  });

  test("Try it with the session previews the advocate channel in the visitor's workspace", async ({ page }) => {
    await signInAs(page, "jordan");
    await page.goto("/platform/api");
    await page.getByLabel(TRY_IT_COPY.questionLabel).fill(CRISIS);
    await page.getByRole("button", { name: TRY_IT_COPY.send }).click();
    await expect(page.getByTestId("try-status")).toContainText("Status 200");
    await expect(page.getByTestId("try-response")).toContainText('"tier": "R4"');
    await page.getByLabel(TRY_IT_COPY.questionLabel).fill("???");
    await page.getByRole("button", { name: TRY_IT_COPY.send }).click();
    await expect(page.getByTestId("try-status")).toContainText("Status 400");
    await expect(page.getByTestId("try-response")).toContainText("Please type a question.");
  });

  test("other roles cannot open the API screen", async ({ page }) => {
    await signInAs(page, "sam");
    await page.goto("/platform/api");
    await expect(page).not.toHaveURL(/\/platform\/api/);
  });
});
