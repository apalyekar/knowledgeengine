import { expect, test, type Page } from "@playwright/test";
import { PERSONAS } from "../../lib/auth/personas";
import { INGEST_COPY } from "../../lib/copy/ingest";
import { PLATFORM_COPY, SKIP_COPY } from "../../lib/copy/platform";
import { NAV, SESSION_ERRORS, SIGN_IN } from "../../lib/copy/shell";
import { TOUR_COPY } from "../../lib/copy/tour";
import { DEFAULT_THRESHOLDS } from "../../lib/settings/thresholdRules";
import { navForRole } from "../../lib/nav";
import published from "../../seed/generated/published.json";
import { E2E_DEMO_PASSWORD, enterDemoPassword } from "./demoPassword";

/** How many of the seed's sample History events (decision log 2026-12-01) have this action in the published state. */
const seededEvents = (action: string) =>
  Object.entries((published as unknown as { docs: Record<string, { action?: string }> }).docs).filter(([k, d]) => k.startsWith("audit/") && d.action === action).length;

/** The number of audit rows the current filter matches, across pages. */
async function auditTotal(page: Page): Promise<number> {
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const status = page.getByTestId("pagination-status");
  if (await status.count()) return Number(/of ([\d,]+)$/.exec((await status.first().textContent()) ?? "")![1].replace(/,/g, ""));
  return page.getByTestId("audit-row").count();
}

const BASE = process.env.BASE_URL ?? "http://localhost:3100";

async function signInAs(page: Page, personaId: string) {
  await page.goto("/signin");
  await enterDemoPassword(page);
  await page.getByTestId(`persona-${personaId}`).click();
}

/** Header menus respond only after hydration; their triggers carry data-ready once they do. */
async function headerReady(page: Page) {
  await expect(page.getByTestId("persona-menu")).toHaveAttribute("data-ready", "true");
  await expect(page.getByTestId("help-menu")).toHaveAttribute("data-ready", "true");
}

function navLinks(page: Page) {
  return page.getByRole("navigation", { name: NAV.label }).getByRole("link");
}

test.describe("sign in", () => {
  for (const persona of PERSONAS) {
    test(`${persona.name} lands on ${persona.home} and sees only allowed navigation`, async ({ page }) => {
      await signInAs(page, persona.id);
      await expect(page).toHaveURL(new URL(persona.home, BASE).toString());
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.getByTestId("persona-menu")).toContainText(persona.name.split(" ").at(-1) ?? "");

      if (persona.role === "member") {
        await expect(page.getByRole("navigation", { name: NAV.label })).toHaveCount(0);
        return;
      }
      const expected = navForRole(persona.role).flatMap((g) => g.items.map((i) => NAV.items[i.key]));
      await expect(navLinks(page)).toHaveText(expected);
    });
  }

  test("Advocate sees Advocate, Knowledge library and Knowledge Graph only", async ({ page }) => {
    await signInAs(page, "sam");
    await expect(navLinks(page)).toHaveText([NAV.items.library, NAV.items.graph, NAV.items.advocate]);
  });

  test("typing a username signs in", async ({ page }) => {
    await page.goto("/signin");
    await page.getByLabel("Username").fill("  Jordan.Admin ");
    await enterDemoPassword(page);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page).toHaveURL(new URL("/platform/overview", BASE).toString());
  });

  test("choosing a demo user from the list fills the username and signs in", async ({ page }) => {
    await page.goto("/signin");
    const box = page.getByRole("combobox", { name: "Username" });
    await page.getByTestId("show-demo-users").click();
    const list = page.getByRole("listbox", { name: "Demo users" });
    await expect(list.getByRole("option")).toHaveCount(PERSONAS.length);
    await list.getByRole("option", { name: /Priya Shah, Knowledge Author/ }).click();
    await expect(box).toHaveValue("priya.author");
    await expect(list).toBeHidden();
    await enterDemoPassword(page);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page).toHaveURL(new URL("/studio/sources", BASE).toString());
  });

  test("typing filters the list and the keyboard chooses a user", async ({ page }) => {
    await page.goto("/signin");
    await enterDemoPassword(page);
    const box = page.getByRole("combobox", { name: "Username" });
    await box.fill("legal");
    const options = page.getByRole("listbox", { name: "Demo users" }).getByRole("option");
    await expect(options).toHaveText([/Dana Ortiz, Legal and Compliance Approver/]);
    await box.press("ArrowDown");
    await expect(box).toHaveAttribute("aria-activedescendant", /option-dana$/);
    await box.press("Enter");
    await expect(box).toHaveValue("dana.legal");
    await expect(box).toHaveAttribute("aria-expanded", "false");
    await box.press("Enter");
    await expect(page).toHaveURL(new URL("/studio/review", BASE).toString());
  });

  test("an unknown username and a wrong password get the same calm message", async ({ page }) => {
    for (const [username, password] of [
      ["nobody", E2E_DEMO_PASSWORD],
      ["priya.author", "not the password"],
    ]) {
      await page.goto("/signin");
      await page.getByLabel("Username").fill(username);
      await page.getByLabel("Demo password").fill(password);
      await page.getByRole("button", { name: "Continue", exact: true }).click();
      await expect(page).toHaveURL(/\/signin\?error=credentials$/);
      await expect(page.getByRole("alert").filter({ hasText: SIGN_IN.errors.credentials })).toBeVisible();
    }
    await expect(page.getByTestId("dev-no-password")).toHaveCount(0);
  });

  test("a quick button fills the username and still asks for the demo password", async ({ page }) => {
    await page.goto("/signin");
    await expect(page.getByTestId("persona-sam")).toBeVisible();
    // Wait for the page to be interactive, so the click runs the button's own handler.
    await expect(page.getByTestId("signin-form")).toHaveAttribute("data-ready", "true");
    await page.getByTestId("persona-sam").click();
    await expect(page).toHaveURL(/\/signin/);
    await expect(page.getByLabel("Demo password")).toBeFocused();
    await expect(page.getByRole("combobox", { name: "Username" })).toHaveValue("sam.advocate");
    await page.getByLabel("Demo password").fill(E2E_DEMO_PASSWORD);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page).toHaveURL(new URL("/advocate", BASE).toString());
  });

  test("the session route refuses a quick sign in without the password", async ({ request }) => {
    const res = await request.post("/api/internal/session", { data: { personaId: "jordan" } });
    expect(res.status()).toBe(401);
    expect(await res.json()).toEqual({ error: SESSION_ERRORS.badCredentials });
  });

  test("the session cookie is HttpOnly, Secure, SameSite Lax and lasts 8 hours", async ({ page, context }) => {
    const before = Date.now() / 1000;
    await signInAs(page, "priya");
    const cookie = (await context.cookies()).find((c) => c.name === "ae_session");
    expect(cookie).toBeDefined();
    expect(cookie?.httpOnly).toBe(true);
    expect(cookie?.secure).toBe(true);
    expect(cookie?.sameSite).toBe("Lax");
    const hours = ((cookie?.expires ?? 0) - before) / 3600;
    expect(hours).toBeGreaterThan(7.9);
    expect(hours).toBeLessThanOrEqual(8.01);
  });

  test("a persona is sent home from a screen its role cannot use", async ({ page }) => {
    await signInAs(page, "priya");
    await page.goto("/platform/overview");
    await expect(page).toHaveURL(new URL("/studio/sources", BASE).toString());
  });

  test("sign out clears the session", async ({ page }) => {
    await signInAs(page, "marcus");
    await headerReady(page);
    await page.getByTestId("persona-menu").click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await expect(page).toHaveURL(new URL("/signin", BASE).toString());
    await page.goto("/studio/review");
    await expect(page).toHaveURL(new URL("/signin", BASE).toString());
  });
});

test.describe("missing or corrupted session", () => {
  test("pages redirect to sign in without a session", async ({ page }) => {
    for (const path of ["/studio/sources", "/chat", "/platform/overview"]) {
      await page.goto(path);
      await expect(page).toHaveURL(new URL("/signin", BASE).toString());
    }
  });

  test("a corrupted cookie redirects pages to sign in", async ({ page, context }) => {
    await context.addCookies([{ name: "ae_session", value: "corrupted.value", url: BASE }]);
    await page.goto("/studio/sources");
    await expect(page).toHaveURL(/\/signin(\?reason=expired)?$/);
    await expect(page.getByRole("alert").filter({ hasText: "Your session ended" })).toBeVisible();
  });

  test("a corrupted cookie gets 401 JSON from internal APIs", async ({ request }) => {
    const response = await request.get("/api/internal/units", { headers: { cookie: "ae_session=corrupted.value" } });
    expect(response.status()).toBe(401);
    expect(response.headers()["content-type"]).toContain("application/json");
    expect(await response.json()).toEqual({ error: "Please sign in again." });
  });

  test("a missing cookie gets 401 JSON from internal APIs", async ({ request }) => {
    const response = await request.get("/api/internal/units");
    expect(response.status()).toBe(401);
    expect(await response.json()).toEqual({ error: "Please sign in again." });
  });
});

test.describe("API docs link", () => {
  test("is hidden from a non admin persona in the footer and help menu", async ({ page }) => {
    await signInAs(page, "marcus");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const footer = page.getByRole("navigation", { name: "Footer" });
    await expect(footer.getByRole("link", { name: "About this demo" })).toBeVisible();
    await expect(footer.getByRole("link", { name: "API docs" })).toHaveCount(0);
    await headerReady(page);
    await page.getByRole("button", { name: "Open help menu" }).click();
    await expect(page.getByRole("menuitem", { name: "About this demo" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "API docs" })).toHaveCount(0);
  });

  test("is hidden on public pages", async ({ page }) => {
    for (const path of ["/signin", "/privacy"]) {
      await page.goto(path);
      const footer = page.getByRole("navigation", { name: "Footer" });
      await expect(footer.getByRole("link", { name: "Privacy note" })).toBeVisible();
      await expect(footer.getByRole("link", { name: "API docs" })).toHaveCount(0);
    }
  });

  test("is shown to the admin in the footer and help menu", async ({ page }) => {
    await signInAs(page, "jordan");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Footer" }).getByRole("link", { name: "API docs" })).toBeVisible();
    await headerReady(page);
    await page.getByRole("button", { name: "Open help menu" }).click();
    await expect(page.getByRole("menuitem", { name: "API docs" })).toBeVisible();
  });
});

/** The tour panel opens after hydration unless the viewer hid it. */
function tour(page: Page) {
  return page.getByTestId("tour-panel");
}

async function doneSteps(page: Page): Promise<number[]> {
  const steps = tour(page).locator("[data-testid^='tour-step-']");
  const out: number[] = [];
  for (let i = 0; i < (await steps.count()); i++) {
    if ((await steps.nth(i).getAttribute("data-done")) === "true") out.push(i + 1);
  }
  return out;
}

async function workspaceId(page: Page): Promise<string> {
  await page.goto("/platform/overview");
  return (await page.getByTestId("workspace-id").textContent()) ?? "";
}

test.describe("guided tour", () => {
  // Wide enough for the tour to dock beside the content, where it opens on sign in.
  test.use({ viewport: { width: 1600, height: 900 } });

  test("opens on sign in, ticks steps 1 to 4 from Skip to published, hides, and reopens from the header", async ({ page }) => {
    await signInAs(page, "jordan");
    await expect(tour(page)).toBeVisible();
    await expect(tour(page).getByRole("heading", { name: TOUR_COPY.title })).toBeVisible();
    await expect(page.getByTestId("tour-progress")).toHaveText(TOUR_COPY.progress(0, 6));
    expect(await doneSteps(page)).toEqual([]);

    const skip = page.getByTestId("tour-skip");
    await skip.getByRole("button", { name: SKIP_COPY.label }).click();
    await skip.getByRole("button", { name: SKIP_COPY.confirm }).click();
    await expect(skip.getByText(SKIP_COPY.done)).toBeVisible();
    await expect(page.getByTestId("tour-progress")).toHaveText(TOUR_COPY.progress(4, 6));
    expect(await doneSteps(page)).toEqual([1, 2, 3, 4]);

    // The skip is recorded as Demo state loaded, not as approvals by the personas: the only approvals are the
    // seed's own sample History events.
    await page.goto("/platform/audit?action=demo_state_loaded");
    await expect(page.getByTestId("audit-row")).toHaveCount(1);
    await page.goto("/platform/audit?action=review_approved");
    expect(await auditTotal(page)).toBe(seededEvents("review_approved"));

    await tour(page).getByRole("button", { name: TOUR_COPY.hide }).click();
    await expect(tour(page)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Tour", exact: true })).toBeFocused();
    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(tour(page)).toHaveCount(0);
    await page.getByRole("button", { name: "Tour", exact: true }).click();
    await expect(tour(page)).toBeVisible();
    await expect(tour(page).getByRole("heading", { name: TOUR_COPY.title })).toBeFocused();
  });

  test("Switch to shortcuts sign in as that persona in the same workspace", async ({ page }) => {
    await signInAs(page, "jordan");
    const before = await workspaceId(page);
    await tour(page).getByTestId("tour-step-1").getByRole("button", { name: TOUR_COPY.switchTo("Priya") }).click();
    await expect(page).toHaveURL(new URL("/studio/sources", BASE).toString());
    await expect(page.getByTestId("persona-menu")).toContainText("Shah");
    await expect(tour(page).getByTestId("tour-step-1")).toContainText(TOUR_COPY.current("Priya"));
    await signInAs(page, "jordan");
    expect(await workspaceId(page)).toBe(before);
  });
});

test.describe("guided tour docked on a wide screen", () => {
  test.use({ viewport: { width: 1600, height: 900 } });
  test("never overlaps the screen's content", async ({ page }) => {
    await signInAs(page, "marcus");
    for (const path of ["/studio/review", "/studio/library"]) {
      await page.goto(path);
      await expect(tour(page)).toBeVisible();
      const main = await page.locator("#main").boundingBox();
      const aside = await tour(page).boundingBox();
      expect(main!.x + main!.width).toBeLessThanOrEqual(aside!.x + 1);
      const overflow = await page.locator("#main").evaluate((el) => el.scrollWidth - el.clientWidth);
      expect(overflow, path).toBeLessThanOrEqual(0);
    }
  });
});

for (const width of [1280, 375]) {
  test.describe(`guided tour at ${width} px`, () => {
    test.use({ viewport: { width, height: 800 } });
    test("does not open by itself, so it covers nothing, and opens on request", async ({ page }) => {
      await signInAs(page, "jordan");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await headerReady(page);
      await expect(tour(page)).toHaveCount(0);
      if (width >= 768) {
        await page.getByRole("button", { name: "Tour", exact: true }).click();
      } else {
        await page.getByTestId("help-menu").click();
        await page.getByRole("menuitem", { name: "Tour" }).click();
      }
      await expect(tour(page)).toBeVisible();
      await expect(tour(page).getByRole("heading", { name: TOUR_COPY.title })).toBeFocused();
      await tour(page).getByRole("button", { name: TOUR_COPY.hide }).click();
      await expect(tour(page)).toHaveCount(0);
      const returnTo = width >= 768 ? page.getByRole("button", { name: "Tour", exact: true }) : page.getByTestId("help-menu");
      await expect(returnTo).toBeFocused();
    });
  });
}

test.describe("guided tour on a narrow screen", () => {
  test.use({ viewport: { width: 600, height: 800 } });
  test("closing it moves focus to the help menu, which can reopen it", async ({ page }) => {
    await signInAs(page, "jordan");
    await headerReady(page);
    await page.getByTestId("help-menu").click();
    await page.getByRole("menuitem", { name: "Tour" }).click();
    await expect(tour(page)).toBeVisible();
    await tour(page).getByRole("button", { name: TOUR_COPY.hide }).click();
    await expect(tour(page)).toHaveCount(0);
    await expect(page.getByTestId("help-menu")).toBeFocused();
  });
});

test.describe("workspaces (acceptance 4)", () => {
  test("two browsers get separate workspaces, and Reset demo restores the seed", async ({ browser }) => {
    // Two browsers, a save and a reset: longer than the default limit when the whole suite shares the server.
    test.setTimeout(90_000);
    const a = await browser.newContext({ baseURL: BASE });
    const b = await browser.newContext({ baseURL: BASE });
    const pageA = await a.newPage();
    const pageB = await b.newPage();
    await signInAs(pageA, "jordan");
    await signInAs(pageB, "jordan");
    const [wsA, wsB] = [await workspaceId(pageA), await workspaceId(pageB)];
    expect(wsA).not.toBe("");
    expect(wsA).not.toBe(wsB);

    // A change in A: a saved threshold. B keeps the default.
    const label = PLATFORM_COPY.settings.fields.retrievalMin.label;
    await pageA.goto("/platform/settings");
    await expect(pageA.getByTestId("thresholds-form")).toHaveAttribute("data-ready", "true");
    await pageA.getByLabel(label).fill("0.5");
    await pageA.getByRole("button", { name: PLATFORM_COPY.settings.save }).click();
    await expect(pageA.getByText(PLATFORM_COPY.settings.saved)).toBeVisible();
    await pageB.goto("/platform/settings");
    await expect(pageB.getByLabel(label)).toHaveValue(String(DEFAULT_THRESHOLDS.retrievalMin));
    await pageA.goto("/platform/audit?action=thresholds_updated");
    await expect(pageA.getByTestId("audit-row")).toHaveCount(1);
    await pageB.goto("/platform/audit?action=thresholds_updated");
    await expect(pageB.getByTestId("audit-row")).toHaveCount(0);

    // Reset demo in A restores the seed: default thresholds and a log holding the reset and the seed's events.
    await pageA.goto("/platform/settings");
    await expect(pageA.getByTestId("thresholds-form")).toHaveAttribute("data-ready", "true");
    const reset = pageA.getByTestId("reset-demo");
    await reset.getByRole("button", { name: PLATFORM_COPY.settings.resetLabel }).click();
    await reset.getByRole("button", { name: PLATFORM_COPY.settings.resetConfirm }).click();
    await expect(reset.getByText(PLATFORM_COPY.settings.resetDone)).toBeVisible();
    await pageA.goto("/platform/settings");
    await expect(pageA.getByLabel(label)).toHaveValue(String(DEFAULT_THRESHOLDS.retrievalMin));
    // The log holds the reset, newest first, after the seed's own sample History events, and no threshold change.
    await pageA.goto("/platform/audit");
    await expect(pageA.getByTestId("audit-row").first()).toHaveAttribute("data-action", "workspace_reset");
    await pageA.goto("/platform/audit?action=workspace_reset");
    await expect(pageA.getByTestId("audit-row")).toHaveCount(1);
    await pageA.goto("/platform/audit?action=thresholds_updated");
    await expect(pageA.getByTestId("audit-row")).toHaveCount(0);
    expect(await workspaceId(pageA)).toBe(wsA);
    await a.close();
    await b.close();
  });
});

test.describe("thresholds editor", () => {
  test("asks to confirm a value below its default before saving it", async ({ page }) => {
    const label = PLATFORM_COPY.settings.fields.groundingMin.label;
    await signInAs(page, "jordan");
    await page.goto("/platform/settings");
    await expect(page.getByTestId("thresholds-form")).toHaveAttribute("data-ready", "true");
    await page.getByLabel(label).fill("0.4");
    await page.getByRole("button", { name: PLATFORM_COPY.settings.save }).click();
    await expect(page.getByText(PLATFORM_COPY.settings.outOfRange(label, 0.5, 0.99))).toBeVisible();

    await page.getByLabel(label).fill("0.55");
    await page.getByRole("button", { name: PLATFORM_COPY.settings.save }).click();
    const confirm = page.getByTestId("thresholds-confirm");
    await expect(confirm).toBeFocused();
    await expect(confirm).toContainText(label.toLowerCase());
    await confirm.getByRole("button", { name: PLATFORM_COPY.settings.confirmSave }).click();
    await expect(page.getByText(PLATFORM_COPY.settings.saved)).toBeVisible();
    await page.reload();
    await expect(page.getByLabel(label)).toHaveValue("0.55");
  });
});

test.describe("shared demo", () => {
  test("platform edits are refused with the showcase copy", async ({ page, context }) => {
    await context.addCookies([{ name: "ae_ws", value: "showcase", url: BASE }]);
    await signInAs(page, "jordan");
    expect(await workspaceId(page)).toBe("showcase");
    const writes: [string, unknown][] = [
      ["/api/internal/settings/thresholds", { ...DEFAULT_THRESHOLDS, retrievalMin: 0.5 }],
      ["/api/internal/workspace/reset", {}],
      ["/api/internal/workspace/skip", {}],
      ["/api/internal/risk-policy/propose", { baseVersion: 1, rules: [] }],
    ];
    for (const [url, data] of writes) {
      const res = await page.request.post(url, { data });
      expect(res.status(), url).toBe(403);
      expect(await res.json(), url).toEqual({ error: INGEST_COPY.showcase });
    }
    await page.goto("/platform/settings");
    await expect(page.getByText(PLATFORM_COPY.showcaseNote)).toBeVisible();
    await expect(page.getByRole("button", { name: PLATFORM_COPY.settings.save })).toBeDisabled();
  });
});

test.describe("platform screens", () => {
  for (const path of ["/platform/overview", "/platform/traces", "/platform/audit", "/platform/risk-policy", "/platform/handoffs", "/platform/settings"]) {
    test(`an advocate opening ${path} is sent home`, async ({ page }) => {
      await signInAs(page, "sam");
      await page.goto(path);
      await expect(page).toHaveURL(new URL("/advocate", BASE).toString());
    });
  }

  test("Jordan proposes a phrase change and Dana approves it", async ({ page }) => {
    const phrase = "please call me back about this";
    await signInAs(page, "jordan");
    await page.goto("/platform/risk-policy");
    await expect(page.getByTestId("propose-form")).toHaveAttribute("data-ready", "true");
    const phrases = page.getByLabel(PLATFORM_COPY.riskPolicy.propose.phrases);
    await phrases.fill(`${await phrases.inputValue()}\n${phrase}`);
    await page.getByRole("button", { name: PLATFORM_COPY.riskPolicy.propose.submit }).click();
    await expect(page.getByText(PLATFORM_COPY.riskPolicy.propose.sent)).toBeVisible();
    await expect(page.getByText(PLATFORM_COPY.riskPolicy.decide.legalOnly)).toBeVisible();

    await signInAs(page, "dana");
    await page.goto("/platform/risk-policy");
    await expect(page.getByText(phrase, { exact: true })).toBeVisible();
    await expect(page.getByTestId("policy-decision")).toHaveAttribute("data-ready", "true");
    await page.getByRole("button", { name: PLATFORM_COPY.riskPolicy.decide.approve }).click();
    await expect(page.getByText(PLATFORM_COPY.riskPolicy.decide.approved)).toBeVisible();
    await expect(page.getByRole("heading", { name: PLATFORM_COPY.riskPolicy.activeTitle(2) })).toBeVisible();
    // The outcome is shown once; a reload does not bring it back.
    await expect(page).toHaveURL(new URL("/platform/risk-policy", BASE).toString());
    await page.reload();
    await expect(page.getByRole("heading", { name: PLATFORM_COPY.riskPolicy.activeTitle(2) })).toBeVisible();
    await expect(page.getByText(PLATFORM_COPY.riskPolicy.decide.approved)).toHaveCount(0);
  });
});

test.describe("security headers", () => {
  test("every page and API response refuses framing and sniffing and trims the referrer", async ({ request }) => {
    for (const path of ["/signin", "/privacy", "/api/internal/keys"]) {
      const res = await request.get(`${BASE}${path}`, { maxRedirects: 0 });
      const h = res.headers();
      expect(h["x-frame-options"], path).toBe("DENY");
      expect(h["content-security-policy"], path).toContain("frame-ancestors 'none'");
      expect(h["x-content-type-options"], path).toBe("nosniff");
      expect(h["referrer-policy"], path).toBe("strict-origin-when-cross-origin");
    }
  });
});
