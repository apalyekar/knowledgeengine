import { expect, test, type Page } from "@playwright/test";
import published from "../../seed/generated/published.json";
import { ADVOCATE_COPY, MEMBER_COPY } from "../../lib/copy/channels";
import { PLATFORM_COPY } from "../../lib/copy/platform";
import { REVIEW_BADGES } from "../../lib/copy/studio";
import { RISK_PROMPT_VERSION } from "../../lib/prompts/risk";
import { enterDemoPassword } from "./demoPassword";

/**
 * Review dates (decision log 2026-12-01). Runs with STORE=memory and AI=fake. Time passing is simulated through
 * the test only route, which may set a unit's review or expiry date in the past; everything else (the Settings
 * screen, retrieval, the final serving check and both channels) runs for real.
 */

type SeedUnit = { published: { title: string; version: number } };
const docs = (published as unknown as { docs: Record<string, SeedUnit> }).docs;
const title = (id: string) => docs[`units/${id}`].published.title;

const TIERS = "u_rx-pricing_v1_1_en";
const TIERS_ES = "u_rx-pricing_v1_1_es";
const CRISIS = "u_safety_crisis_en";
const PRICING = "How much will my prescription cost?";
const CRISIS_Q = "I don't see the point in going on";
const R = PLATFORM_COPY.review;

const fenced = (q: string) => `<question>\n${q}\n</question>`;
const RULES = [
  {
    match: [`Prompt ${RISK_PROMPT_VERSION}`, fenced(PRICING)],
    response: { tier: "R1", category: "none", confidence: 0.95, alternativeTier: "none", alternativeCategory: "none", expedited: false, rationale: "A general price question." },
  },
  {
    match: ["Prompt core.v1", `ref="${TIERS}@1"`, fenced(PRICING)],
    response: {
      abstain: false,
      abstainReason: "none",
      answer: "Tier 2 covers generic drugs with a 10 dollar copay.",
      citations: [{ unitId: TIERS, version: 1, quote: "Tier 2 covers generic drugs with a 10 dollar copay." }],
      scriptIds: [],
      taskId: "",
    },
  },
];

async function signInAs(page: Page, personaId: string) {
  await page.goto("/signin");
  await enterDemoPassword(page);
  await page.getByTestId(`persona-${personaId}`).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/signin"));
}

async function skipToPublished(page: Page) {
  expect((await page.request.post("/api/internal/workspace/skip")).ok()).toBe(true);
}

/** Scripts the fake model and, optionally, moves unit dates to simulate time passing. */
async function scriptModel(page: Page, unitDates: { unitId: string; reviewBy?: string; expiresAt?: string | null }[] = []) {
  const res = await page.request.post("/api/internal/dev/fake-ai", { data: { rules: RULES, retrievalMin: 0.15, unitDates } });
  expect(res.ok()).toBe(true);
}

const yesterday = () => new Date(Date.now() - 86_400_000).toISOString();

async function askAdvocate(page: Page, question: string) {
  await page.goto("/advocate");
  await expect(page.getByTestId("advocate-form")).toHaveAttribute("data-ready", "true");
  const result = page.getByTestId("advocate-result");
  const asked = Number(await result.getAttribute("data-asked"));
  await page.getByLabel(ADVOCATE_COPY.questionLabel, { exact: true }).fill(question);
  await page.getByRole("button", { name: ADVOCATE_COPY.ask, exact: true }).click();
  await expect(result).toHaveAttribute("data-asked", String(asked + 1));
  await expect(result).toHaveAttribute("data-state", "done", { timeout: 30_000 });
}

async function askMember(page: Page, question: string) {
  await page.goto("/chat");
  await expect(page.getByTestId("chat-form")).toHaveAttribute("data-ready", "true");
  const before = await page.getByTestId("assistant-turn").count();
  await page.getByLabel(MEMBER_COPY.inputLabel, { exact: true }).fill(question);
  await page.getByRole("button", { name: MEMBER_COPY.send }).click();
  const turn = page.getByTestId("assistant-turn").nth(before);
  await expect(turn).toBeVisible({ timeout: 30_000 });
  return turn;
}

async function openSettings(page: Page) {
  await page.goto("/platform/settings");
  await expect(page.getByTestId("review-settings-form")).toHaveAttribute("data-ready", "true");
}

test.describe("review dates", () => {
  test("the Admin changes the review setting, and it is saved as a new version and audited", async ({ page }) => {
    await signInAs(page, "jordan");
    await openSettings(page);
    await expect(page.getByTestId("review-safety-rule")).toContainText(R.safetyRule);
    await expect(page.getByTestId("review-settings-version")).toHaveText(R.version(1));
    await page.getByLabel(`${R.overdueLabel}: ${R.types.article}`).selectOption("offline_after_grace");
    await page.getByLabel(R.graceLabel).selectOption("7");
    await page.getByRole("button", { name: R.save }).click();
    await expect(page.getByText(R.saved)).toBeVisible();
    await expect(page.getByTestId("review-settings-version")).toHaveText(R.version(2));
    await page.reload();
    await expect(page.getByLabel(`${R.overdueLabel}: ${R.types.article}`)).toHaveValue("offline_after_grace");
    await expect(page.getByLabel(R.graceLabel)).toHaveValue("7");
    await page.goto("/platform/audit?action=review_settings_updated");
    await expect(page.getByTestId("audit-row")).toHaveCount(1);
  });

  test("a unit past its review date and grace period disappears from answers on both channels", async ({ page }) => {
    // Six sign ins and three answers: longer than the 30 second default on a busy machine.
    test.setTimeout(90_000);
    await signInAs(page, "jordan");
    await skipToPublished(page);
    await scriptModel(page);
    await openSettings(page);
    await page.getByLabel(`${R.overdueLabel}: ${R.types.article}`).selectOption("offline_after_grace");
    await page.getByLabel(R.graceLabel).selectOption("0");
    await page.getByRole("button", { name: R.save }).click();
    await expect(page.getByText(R.saved)).toBeVisible();

    // Before the date passes: both channels cite the tier article.
    await signInAs(page, "sam");
    await askAdvocate(page, PRICING);
    await expect(page.getByTestId("citation").first()).toHaveAttribute("data-unit", TIERS);

    // The review date passes for the article and its Spanish variant.
    await scriptModel(page, [
      { unitId: TIERS, reviewBy: yesterday() },
      { unitId: TIERS_ES, reviewBy: yesterday() },
    ]);
    await askAdvocate(page, PRICING);
    await expect(page.locator(`[data-testid="citation"][data-unit="${TIERS}"]`)).toHaveCount(0);

    await signInAs(page, "alex");
    const turn = await askMember(page, PRICING);
    await expect(turn.getByTestId("member-source").filter({ hasText: title(TIERS) })).toHaveCount(0);

    // Advocates no longer find it in the library, as for a piece taken offline.
    await signInAs(page, "sam");
    await page.goto("/studio/library");
    await expect(page.getByTestId("library-row").filter({ hasText: title(TIERS) })).toHaveCount(0);
    await page.goto(`/studio/library/${TIERS}`);
    await expect(page.getByRole("heading", { level: 1 })).not.toHaveText(title(TIERS));

    // The library says why, and can filter for it.
    await signInAs(page, "jordan");
    await page.goto(`/studio/library?review=offline_review`);
    const row = page.getByTestId("library-row").filter({ hasText: title(TIERS) });
    await expect(row).toHaveCount(1);
    await expect(row.getByTestId("library-review")).toContainText(REVIEW_BADGES.offline_review);
  });

  test("the crisis script stays live when overdue and expired, and is flagged urgent", async ({ page }) => {
    await signInAs(page, "jordan");
    await skipToPublished(page);
    const saved = await page.request.post("/api/internal/settings/review", {
      data: {
        periodMonths: { article: 12, task: 12, script: 12 },
        onOverdue: { article: "offline_after_grace", task: "offline_after_grace", script: "offline_after_grace" },
        graceDays: 0,
      },
    });
    expect(saved.ok()).toBe(true);
    await scriptModel(page, [{ unitId: CRISIS, reviewBy: new Date(Date.now() - 30 * 86_400_000).toISOString(), expiresAt: yesterday() }]);

    await signInAs(page, "sam");
    await askAdvocate(page, CRISIS_Q);
    const script = page.locator(`[data-testid="script"][data-unit="${CRISIS}"]`);
    await expect(script).toContainText("988");

    await signInAs(page, "alex");
    const turn = await askMember(page, CRISIS_Q);
    await expect(turn).toHaveAttribute("data-kind", "urgent");
    await expect(turn).toContainText("988");

    await signInAs(page, "jordan");
    await page.goto(`/studio/library?review=overdue`);
    const row = page.getByTestId("library-row").filter({ hasText: title(CRISIS) });
    await expect(row.getByTestId("library-review")).toContainText(REVIEW_BADGES.urgent);
  });
});
