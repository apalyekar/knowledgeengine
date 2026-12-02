import { expect, test, type Page } from "@playwright/test";
import { GAP_COPY, GAPS_SCREEN } from "../../lib/copy/gaps";
import { UNIT_BADGES } from "../../lib/copy/studio";
import { GAP_DRAFT_PROMPT_VERSION } from "../../lib/prompts/gapDraft";
import { RISK_PROMPT_VERSION } from "../../lib/prompts/risk";
import { enterDemoPassword } from "./demoPassword";

/**
 * Runs with STORE=memory and AI=fake (playwright.config.ts). Each test gets a fresh browser and workspace. The
 * fake model's risk decision and draft are scripted for this workspace; retrieval, the answer flow, the gaps
 * record, checks and the screens run for real.
 */

const TIERS = "u_rx-pricing_v1_1_en";
const QUESTION = "What is the tier 2 generic drug copay when the pharmacy mails the drugs to me?";
const fenced = (q: string) => `<question>\n${q}\n</question>`;

const RULES = [
  {
    match: [`Prompt ${RISK_PROMPT_VERSION}`, fenced(QUESTION)],
    response: { tier: "R1", category: "none", confidence: 0.95, alternativeTier: "none", alternativeCategory: "none", expedited: false, rationale: "A general price question." },
  },
  {
    match: [`Prompt ${GAP_DRAFT_PROMPT_VERSION}`, `id="${TIERS}"`],
    response: {
      supported: true,
      reason: "",
      title: "Generic drug copay",
      summary: "What a member pays for a generic drug.",
      regulatedClass: "none",
      rationale: "Covers the tier 2 generic copay from the drug tiers article.",
      confidence: 0.8,
      usedUnitIds: [TIERS],
      draft: { type: "article", sections: [{ heading: "Generic drugs", text: "Tier 2 covers generic drugs with a 10 dollar copay for a 30 day supply." }] },
    },
  },
];

async function signInAs(page: Page, personaId: string) {
  await page.goto("/signin");
  await enterDemoPassword(page);
  await page.getByTestId(`persona-${personaId}`).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/signin"));
}

test("a declined R1 question appears in Unanswered questions and an Author drafts an answer (acceptance 22g)", async ({ page }) => {
  test.setTimeout(120_000);
  await signInAs(page, "sam");
  expect((await page.request.post("/api/internal/workspace/skip")).ok()).toBe(true);
  expect((await page.request.post("/api/internal/dev/fake-ai", { data: { rules: RULES, retrievalMin: 0.15 } })).ok()).toBe(true);

  const asked = await page.request.post("/api/internal/answer", { data: { question: QUESTION, channel: "advocate" } });
  expect(asked.ok()).toBe(true);
  expect(await asked.json()).toMatchObject({ abstained: true, risk: { tier: "R1" } });

  // The Advocate has no gaps screen.
  await page.goto("/studio/gaps");
  await expect(page).not.toHaveURL(/\/studio\/gaps/);

  await signInAs(page, "priya");
  await page.goto("/studio/gaps");
  await expect(page.getByRole("heading", { level: 1, name: GAPS_SCREEN.title })).toBeVisible();
  // The seed's sample questions are listed too; this question has its own row.
  const row = page.getByTestId("gap-row").filter({ hasText: QUESTION });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(QUESTION);
  await expect(row.getByTestId("gap-count")).toHaveText("1");

  // Filtering to the other knowledge base shows the filtered empty state.
  await page.getByLabel(GAPS_SCREEN.kbLabel).selectOption("member_services");
  await page.getByRole("button", { name: GAPS_SCREEN.apply }).click();
  await expect(page.getByText(GAPS_SCREEN.emptyFiltered)).toBeVisible();
  await page.getByRole("link", { name: GAPS_SCREEN.clear }).first().click();
  await expect(row).toHaveCount(1);

  const cell = row.getByTestId("draft-gap");
  await expect(cell).toHaveAttribute("data-ready", "true");
  await cell.getByRole("button", { name: new RegExp(GAPS_SCREEN.draft) }).click();
  await expect(cell.getByRole("status").filter({ hasText: GAP_COPY.drafted })).toBeAttached({ timeout: 60_000 });
  const draft = row.getByTestId("gap-draft");
  await expect(draft).toContainText(UNIT_BADGES.draft);
  await expect(cell.getByRole("button", { name: new RegExp(GAPS_SCREEN.draft) })).toHaveCount(0);

  // The question's page shows the trace and the same draft.
  await row.getByRole("link", { name: QUESTION }).click();
  await page.waitForURL(/\/studio\/gaps\/gap_[a-f0-9]{20}$/);
  await expect(page.getByTestId("gap-question")).toHaveText(QUESTION);
  await expect(page.getByTestId("gap-trace")).toHaveCount(1);
  const panel = page.getByRole("region", { name: GAPS_SCREEN.draftTitle });
  await expect(panel.getByTestId("gap-draft")).toContainText(UNIT_BADGES.draft);

  // The draft opens in the editor, as a normal draft.
  await panel.getByTestId("gap-draft").getByRole("link", { name: new RegExp(GAPS_SCREEN.openDraft) }).click();
  await page.waitForURL(/\/studio\/units\/u_gap_[a-f0-9]{20}_en$/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Generic drug copay");
});

test("a new workspace lists the sample declined questions, each with its traces", async ({ page }) => {
  await signInAs(page, "marcus");
  await page.goto("/studio/gaps");
  await expect(page.getByRole("heading", { level: 1, name: GAPS_SCREEN.title })).toBeVisible();
  const rows = page.getByTestId("gap-row");
  await expect(rows.first()).toBeVisible();
  expect(await rows.count()).toBeGreaterThanOrEqual(2);
  await rows.first().getByRole("link").first().click();
  await page.waitForURL(/\/studio\/gaps\/gap_[a-f0-9]{20}$/);
  await expect(page.getByTestId("gap-trace").first()).toBeVisible();
  await expect(page.getByText(GAPS_SCREEN.traceMissing)).toHaveCount(0);
});

// The page streams inside the app loading boundary, so the not found page is shown with a noindex tag; the HTTP
// status is already sent by then (Next streaming), which is why this checks the page rather than the status.
test("an unknown question id shows the not found page with a way back", async ({ page }) => {
  await signInAs(page, "priya");
  await page.goto("/studio/gaps/gap_00000000000000000000");
  await expect(page.locator("meta[name=robots]").first()).toHaveAttribute("content", /noindex/);
  await expect(page.getByText(GAPS_SCREEN.detailNotFound)).toBeVisible();
  await expect(page.getByRole("link", { name: GAPS_SCREEN.backToList })).toBeVisible();
});
