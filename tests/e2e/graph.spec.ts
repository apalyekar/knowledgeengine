import { expect, test, type Page } from "@playwright/test";
import published from "../../seed/generated/published.json";
import { GRAPH_SCREEN } from "../../lib/copy/graph";
import { NAV } from "../../lib/copy/shell";
import { EDITOR } from "../../lib/copy/studio";
import { enterDemoPassword } from "./demoPassword";

/**
 * The Knowledge Graph (decision log 2026-12-01). Runs with STORE=memory and AI=fake on the published seed, which has
 * stored edges around the pricing pieces. Time passing for the review rule uses the same test only route as
 * reviewDates.spec.ts.
 */

type SeedUnit = { title: string; published: { title: string } | null };
const docs = (published as unknown as { docs: Record<string, SeedUnit> }).docs;
const title = (id: string) => docs[`units/${id}`].published?.title ?? docs[`units/${id}`].title;

const MAIL_ORDER = "u_rx-pricing_v1_4_en";
const DISCLAIMER = "u_rx-pricing_v1_0_en";
const TIERS = "u_rx-pricing_v1_1_en";
const TIERS_ES = "u_rx-pricing_v1_1_es";
const HANDOFF = "u_handoff_clinical_en";
const PRICING_AREA = "Pharmacy|Pricing";

async function signInAs(page: Page, personaId: string) {
  await page.goto("/signin");
  await enterDemoPassword(page);
  await page.getByTestId(`persona-${personaId}`).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/signin"));
}

async function skipToPublished(page: Page) {
  expect((await page.request.post("/api/internal/workspace/skip")).ok()).toBe(true);
}

const node = (page: Page, id: string) => page.locator(`[data-testid="graph-node"][data-id="${id}"]`);

async function openGraph(page: Page) {
  await page.goto("/studio/graph");
  await expect(page.getByTestId("graph-canvas")).toBeVisible();
}

test.describe("knowledge graph", () => {
  test("an author opens the graph from the nav, changes topic, opens a piece and follows Open in editor", async ({ page }) => {
    await signInAs(page, "priya");
    await skipToPublished(page);
    await page.goto("/studio/library");
    const nav = page.getByRole("navigation", { name: NAV.label });
    await expect(nav.getByRole("link", { name: NAV.items.library })).toBeVisible();
    const items = nav.getByRole("link");
    const names = await items.allInnerTexts();
    expect(names[names.indexOf(NAV.items.library) + 1]).toBe(NAV.items.graph);
    await nav.getByRole("link", { name: NAV.items.graph }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(GRAPH_SCREEN.title);
    await expect(page.getByTestId("graph-canvas")).toHaveAttribute("aria-label", /Knowledge graph with/);

    // Opens on the busiest topic area: the handoff scripts.
    await expect(node(page, HANDOFF)).toHaveCount(1);
    await expect(node(page, MAIL_ORDER)).toHaveCount(0);

    // The topic picker changes the nodes.
    await page.getByTestId("graph-topic").selectOption(PRICING_AREA);
    await expect(node(page, MAIL_ORDER)).toHaveCount(1);
    await expect(node(page, HANDOFF)).toHaveCount(0);
    // Retired pieces stay hidden by default.
    await expect(node(page, "u_call-scripts_v1_2_en")).toHaveCount(0);

    // Clicking a node opens the side panel with its links grouped by type.
    await node(page, MAIL_ORDER).click();
    const panel = page.getByTestId("graph-panel");
    await expect(panel.getByRole("heading", { level: 2 })).toHaveText(title(MAIL_ORDER));
    await expect(panel.getByTestId("graph-panel-group").filter({ hasText: GRAPH_SCREEN.linkLabels.requires_disclaimer })).toContainText(title(DISCLAIMER));
    await expect(panel.getByTestId("graph-panel-group").filter({ hasText: GRAPH_SCREEN.linkLabels.uses })).toContainText(title(TIERS));

    // A link focuses that node.
    await panel.getByRole("button", { name: GRAPH_SCREEN.panel.focus(title(DISCLAIMER)) }).click();
    await expect(panel.getByRole("heading", { level: 2 })).toHaveText(title(DISCLAIMER));
    await expect(node(page, DISCLAIMER)).toHaveAttribute("data-selected", "true");

    await node(page, MAIL_ORDER).click();
    await panel.getByTestId("graph-open-editor").click();
    await page.waitForURL(`**/studio/units/${MAIL_ORDER}`);
  });

  test("the list view shows the same pieces and links, and search finds a piece", async ({ page }) => {
    await signInAs(page, "priya");
    await skipToPublished(page);
    await openGraph(page);
    await page.getByTestId("graph-topic").selectOption(PRICING_AREA);
    const drawnNodes = await page.getByTestId("graph-node").count();
    const drawnLinks = await page.getByTestId("graph-link").count();

    await page.getByRole("checkbox", { name: GRAPH_SCREEN.showList }).check();
    await expect(page.getByTestId("graph-canvas")).toHaveCount(0);
    await expect(page.getByTestId("graph-list-row")).toHaveCount(drawnNodes);
    // Each link is listed from both of its ends.
    await expect(page.getByTestId("graph-list-link")).toHaveCount(drawnLinks * 2);
    const row = page.locator(`[data-testid="graph-list-row"][data-id="${MAIL_ORDER}"]`);
    await expect(row).toContainText(`${GRAPH_SCREEN.linkLabels.requires_disclaimer}: ${title(DISCLAIMER)}`);
    await expect(row).toContainText(`${GRAPH_SCREEN.linkLabels.uses}: ${title(TIERS)}`);
    await row.getByRole("button", { name: GRAPH_SCREEN.list.select(title(MAIL_ORDER)) }).click();
    await expect(page.getByTestId("graph-panel").getByRole("heading", { level: 2 })).toHaveText(title(MAIL_ORDER));

    // Search finds a piece in another topic area and switches to it.
    await page.getByRole("checkbox", { name: GRAPH_SCREEN.showList }).uncheck();
    await page.getByLabel(GRAPH_SCREEN.searchLabel).fill(title(HANDOFF));
    await page.getByTestId("graph-search-result").first().click();
    await expect(node(page, HANDOFF)).toHaveAttribute("data-selected", "true");
    await expect(page.getByTestId("graph-panel").getByRole("heading", { level: 2 })).toHaveText(title(HANDOFF));

    // A filter that leaves nothing shows a plain sentence.
    await page.getByLabel(GRAPH_SCREEN.statusLabel).selectOption("retired");
    await expect(page.getByTestId("graph-empty")).toContainText(GRAPH_SCREEN.empty);
  });

  test("an advocate never sees a piece the review rule stopped", async ({ page }) => {
    test.setTimeout(60_000);
    await signInAs(page, "jordan");
    await skipToPublished(page);
    const saved = await page.request.post("/api/internal/settings/review", {
      data: { periodMonths: { article: 12, task: 12, script: 12 }, onOverdue: { article: "offline_after_grace", task: "flag", script: "flag" }, graceDays: 0 },
    });
    expect(saved.ok()).toBe(true);
    const yesterday = new Date(Date.now() - 86_400_000).toISOString();
    const moved = await page.request.post("/api/internal/dev/fake-ai", {
      data: { rules: [], unitDates: [{ unitId: TIERS, reviewBy: yesterday }, { unitId: TIERS_ES, reviewBy: yesterday }] },
    });
    expect(moved.ok()).toBe(true);

    // Other roles still see it, marked as offline by date.
    await openGraph(page);
    await page.getByTestId("graph-topic").selectOption(PRICING_AREA);
    await expect(node(page, TIERS)).toHaveAttribute("data-serving", "stopped");

    await signInAs(page, "sam");
    await openGraph(page);
    await page.getByTestId("graph-topic").selectOption(PRICING_AREA);
    await expect(node(page, MAIL_ORDER)).toHaveCount(1);
    await expect(node(page, TIERS)).toHaveCount(0);
    await expect(node(page, TIERS_ES)).toHaveCount(0);
    await page.getByTestId("graph-topic").selectOption("");
    await expect(node(page, TIERS)).toHaveCount(0);
    await page.getByRole("checkbox", { name: GRAPH_SCREEN.showList }).check();
    await expect(page.getByTestId("graph-list")).not.toContainText(title(TIERS));

    // Viewers get Open, which goes to the read only library page.
    await page.getByRole("button", { name: GRAPH_SCREEN.list.select(title(MAIL_ORDER)) }).click();
    await expect(page.getByTestId("graph-open")).toHaveAttribute("href", `/studio/library/${MAIL_ORDER}`);
    await expect(page.getByTestId("graph-open-editor")).toHaveCount(0);
  });

  test("the author sees a newer working copy in the panel; an advocate sees published facts only", async ({ page }) => {
    test.setTimeout(60_000);
    await signInAs(page, "priya");
    await skipToPublished(page);
    await page.goto(`/studio/units/${MAIL_ORDER}`);
    await page.getByLabel(EDITOR.summaryLabel, { exact: true }).fill("How to check a drug price for a member, step by step.");
    await page.getByRole("button", { name: EDITOR.save }).click();
    await expect(page.getByRole("status").filter({ hasText: EDITOR.saved })).toBeVisible();

    await openGraph(page);
    await page.getByTestId("graph-topic").selectOption(PRICING_AREA);
    await node(page, MAIL_ORDER).click();
    await expect(page.getByTestId("graph-panel-working")).toContainText(GRAPH_SCREEN.panel.version(2));

    await signInAs(page, "sam");
    await openGraph(page);
    await page.getByTestId("graph-topic").selectOption(PRICING_AREA);
    await node(page, MAIL_ORDER).click();
    await expect(page.getByTestId("graph-panel")).toContainText(GRAPH_SCREEN.panel.version(1));
    await expect(page.getByTestId("graph-panel-working")).toHaveCount(0);
    await expect(page.getByTestId("graph-panel")).not.toContainText(GRAPH_SCREEN.panel.workingStatus);
  });

  test("search reaches a piece in another topic area without changing the status filter", async ({ page }) => {
    await signInAs(page, "priya");
    await skipToPublished(page);
    await openGraph(page);
    await page.getByLabel(GRAPH_SCREEN.statusLabel).selectOption("live");
    await page.getByLabel(GRAPH_SCREEN.searchLabel).fill(title(MAIL_ORDER));
    await page.getByTestId("graph-search-result").first().click();
    await expect(node(page, MAIL_ORDER)).toHaveAttribute("data-selected", "true");
    await expect(page.getByTestId("graph-topic")).toHaveValue(PRICING_AREA);
    await expect(page.getByLabel(GRAPH_SCREEN.statusLabel)).toHaveValue("live");

    // A retired piece is hidden by the status filter: the screen says so and keeps the filter.
    await page.getByLabel(GRAPH_SCREEN.searchLabel).fill(title("u_call-scripts_v1_2_en"));
    await page.getByTestId("graph-search-result").first().click();
    await expect(page.getByTestId("graph-notice")).toContainText(GRAPH_SCREEN.hiddenByStatus(title("u_call-scripts_v1_2_en"), false));
    await expect(page.getByLabel(GRAPH_SCREEN.statusLabel)).toHaveValue("live");
  });
});
