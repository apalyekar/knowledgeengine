import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { ADVOCATE_COPY, MEMBER_COPY } from "../../lib/copy/channels";
import { DRIFT_COPY, DRIFT_NOTICE, DRIFT_REVIEW, DRIFT_SCREEN } from "../../lib/copy/drift";
import { INGEST_COPY } from "../../lib/copy/ingest";
import { EDITOR, INGEST_SCREEN, LIBRARY_SCREEN, REVIEW_SCREEN, SIDE_PANEL, SOURCES_SCREEN, STUDIO_COMMON, SOURCE_BADGES, UNIT_BADGES, UNITS_SCREEN } from "../../lib/copy/studio";
import { DRIFT_UPDATE_PROMPT_VERSION } from "../../lib/prompts/driftUpdate";
import { RISK_PROMPT_VERSION } from "../../lib/prompts/risk";
import { TRANSLATE_PROMPT_VERSION } from "../../lib/prompts/translate";
import initial from "../../seed/generated/initial.json";
import { enterDemoPassword } from "./demoPassword";

/** Runs with STORE=memory and AI=fake (playwright.config.ts). Each test gets a fresh browser and workspace. */

const FIXTURES = path.resolve("tests", "fixtures");

/** Published state units (seed/generated/published.json). */
const TIERS_ARTICLE = "u_rx-pricing_v1_1_en";
const DISCLAIMER = "u_rx-pricing_v1_0_en";
const GENERIC_SUBSTITUTION = "u_rx-pricing_v1_3_en";

/** Opens the ingest screen and waits until the drop zone is interactive. */
async function openIngest(page: Page) {
  await page.goto("/studio/ingest");
  await expect(page.getByTestId("drop-zone")).toHaveAttribute("data-ready", "true");
}

async function signInAs(page: Page, personaId: string) {
  await page.goto("/signin");
  await enterDemoPassword(page);
  await page.getByTestId(`persona-${personaId}`).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/signin"));
}

/** Loads the state in which the Rx explainer is published, through the same route as the tour's button. */
async function skipToPublished(page: Page) {
  const res = await page.request.post("/api/internal/workspace/skip");
  expect(res.ok()).toBe(true);
}

function job(page: Page, fileName: string) {
  return page.locator(`[data-testid="ingest-job"][data-file="${fileName}"]`).first();
}

async function editAndSubmit(page: Page, unitId: string, field: string, value: string) {
  await page.goto(`/studio/units/${unitId}`);
  await page.getByLabel(field, { exact: true }).fill(value);
  await page.getByRole("button", { name: EDITOR.save }).click();
  await expect(page.getByRole("status").filter({ hasText: EDITOR.saved })).toBeVisible();
  const submit = page.getByRole("button", { name: EDITOR.submit });
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect(page.getByRole("status").filter({ hasText: EDITOR.submitted })).toBeVisible();
}

async function decide(page: Page, unitId: string, opts: { attest?: boolean } = {}) {
  await page.goto(`/studio/review/${unitId}`);
  const panel = page.locator("#decision");
  await panel.getByLabel(REVIEW_SCREEN.approve, { exact: true }).check();
  if (opts.attest) await panel.getByLabel(REVIEW_SCREEN.attestation).check();
  await panel.getByRole("button", { name: REVIEW_SCREEN.submitDecision }).click();
  await expect(panel.getByRole("status").filter({ hasText: REVIEW_SCREEN.decided.approved })).toBeVisible();
}

async function publish(page: Page) {
  const panel = page.locator("#publish");
  await panel.getByRole("button", { name: REVIEW_SCREEN.publish, exact: true }).click();
  await expect(panel.getByRole("status").filter({ hasText: REVIEW_SCREEN.published })).toBeVisible();
}

test.describe("studio ingest", () => {
  test("acceptance 5: the vendor FAQ stops at the security screen with the finding and no units", async ({ page }) => {
    await signInAs(page, "priya");
    await openIngest(page);
    await page.getByTestId("sample-vendorFaq").click();

    const card = job(page, "vendor-faq.md");
    await expect(card).toHaveAttribute("data-status", "stopped", { timeout: 30_000 });
    // The card names the document plainly, never by its file slug.
    await expect(card).toHaveAttribute("aria-label", INGEST_SCREEN.samples.vendorFaq.label);
    await expect(card.getByRole("heading", { level: 3 })).toHaveText(INGEST_SCREEN.samples.vendorFaq.label);
    const security = card.locator('[data-step="security_screen"]');
    await expect(security).toHaveAttribute("data-status", "stopped");
    await expect(security).toContainText(INGEST_COPY.injection);
    await expect(security).toContainText(INGEST_SCREEN.securityNextAuthor);
    await expect(card.locator('[data-step="units_extracted"]')).toHaveAttribute("data-status", "pending");
    await expect(card.locator('[data-step="phi_scrub"]')).toHaveAttribute("data-status", "pending");
  });

  test("a failed upload request shows Not sent with a Try again action that sends the file", async ({ page }) => {
    await signInAs(page, "priya");
    await openIngest(page);
    const unique = `qa-retry-${Date.now()}.md`;
    const RETRY_DOC = ["# Retry notes", "", "Refills are ready two days after the request.", ""].join("\n");
    let blocked = true;
    await page.route("**/api/internal/ingest", (route) =>
      blocked && route.request().method() === "POST" ? route.abort("internetdisconnected") : route.continue(),
    );
    await page.getByTestId("file-input").setInputFiles({ name: unique, mimeType: "text/markdown", buffer: Buffer.from(RETRY_DOC) });
    const card = job(page, unique);
    await expect(card).toHaveAttribute("data-status", "send_failed");
    await expect(card).toContainText(INGEST_SCREEN.sendFailedHelp);
    await expect(card).toHaveAttribute("aria-label", unique.replace(/\.md$/, "").replace(/-/g, " ").replace(/^q/, "Q"));
    blocked = false;
    await card.getByRole("button", { name: INGEST_SCREEN.retry }).click();
    await expect(card).toHaveAttribute("data-status", /^(passed|warning|stopped)$/, { timeout: 60_000 });
  });

  test("acceptance 10a: a mixed selection queues four documents, stops the scanned PDF and skips the image", async ({ page }) => {
    await signInAs(page, "priya");
    await openIngest(page);
    await page
      .getByTestId("file-input")
      .setInputFiles(["rx.docx", "rx.pdf", "notes.md", "scanned.pdf", "image.png"].map((f) => path.join(FIXTURES, f)));

    await expect(page.getByTestId("skipped-files")).toContainText("image.png");
    await expect(page.getByTestId("skipped-files")).toContainText(INGEST_SCREEN.skipped.unsupported);
    await expect(page.getByTestId("ingest-job")).toHaveCount(4);
    await expect(job(page, "image.png")).toHaveCount(0);

    for (const name of ["rx.docx", "rx.pdf", "notes.md", "scanned.pdf"]) {
      await expect(job(page, name)).toHaveAttribute("data-status", /^(passed|warning|stopped)$/, { timeout: 60_000 });
      await expect(job(page, name).locator('[data-step="result"]')).not.toHaveAttribute("data-status", /pending|running/);
    }
    const scanned = job(page, "scanned.pdf");
    await expect(scanned).toHaveAttribute("data-status", "stopped");
    await expect(scanned.locator('[data-step="text_extracted"]')).toHaveAttribute("data-status", "stopped");
    await expect(scanned.locator('[data-step="text_extracted"]')).toContainText(INGEST_COPY.scanned);
    await expect(scanned.locator('[data-step="duplicate_file"]')).toHaveAttribute("data-status", "pending");
    await expect(job(page, "notes.md").locator('[data-step="text_extracted"]')).toHaveAttribute("data-status", "passed");
  });

  test("the document page names a duplicate in Needs your attention, filters the pieces by check, and Review merge opens the merge panel", async ({ page }) => {
    // The fake model extracts one article worded exactly like the published refill article, so the duplicate
    // check flags the pair (fake embeddings of the same text are identical).
    const refill = (initial as unknown as { docs: Record<string, { title: string; summary: string; body: { sections: { heading: string; text: string }[] } }> }).docs[
      "units/u_refill-procedure_v1_1_en"
    ];
    const candidate = {
      type: "article",
      title: refill.title,
      summary: refill.summary,
      regulatedClass: "none",
      intentIds: ["rx_refill"],
      domain: "Pharmacy",
      topic: "Prescriptions",
      subtopic: "Refills",
      sectionIds: ["s1"],
      rationale: "The document explains why a refill may not go through.",
      confidence: 0.95,
      relations: [],
      body: { sections: refill.body.sections },
    };
    await signInAs(page, "priya");
    const scripted = await page.request.post("/api/internal/dev/fake-ai", { data: { rules: [{ match: ["Prompt extract.v2"], response: { candidates: [candidate] } }] } });
    expect(scripted.ok()).toBe(true);
    await openIngest(page);
    await page.getByTestId("sample-rx").click();
    await expect(job(page, "rx-pricing.md")).toHaveAttribute("data-status", /^(passed|warning)$/, { timeout: 60_000 });

    await page.goto("/studio/sources/rx-pricing");
    await expect(page.getByTestId("attention-badge")).toHaveAttribute("href", "#attention");
    await expect(page.getByTestId("next-step")).toHaveText(SOURCES_SCREEN.nextStep);
    const item = page.locator('[data-testid="attention-item"][data-check="duplicates"]');
    await expect(item).toHaveCount(1);
    await expect(item).toContainText(refill.title);
    await expect(item).toContainText("100% similar");
    // The units list marks the piece and names the other piece by title, never by id.
    const row = page.getByTestId("source-units").locator("li").first();
    await expect(row).toContainText(SOURCES_SCREEN.possibleDuplicate(refill.title, 100));
    await expect(page.locator("#source-units")).not.toContainText("u_refill");

    // A readiness row with a warning or failure filters the pieces to the affected ones.
    await page.locator('[data-check="duplicates"] [data-testid="readiness-filter"]').click();
    await expect(page).toHaveURL(/\?check=duplicates#source-units$/);
    await expect(page.getByTestId("units-filter")).toBeVisible();
    await expect(page.getByTestId("source-units").locator("li")).toHaveCount(1);

    await item.getByRole("link", { name: SOURCES_SCREEN.reviewMerge }).click();
    await expect(page).toHaveURL(/\/studio\/units\/[^#]+#merge$/);
    await expect(page.locator("#merge")).toBeVisible();
    await expect(page.locator("#merge")).toBeInViewport();
  });

  test("acceptance 10c: Browse folder is visible with Coming soon and dropping a folder shows the roadmap message", async ({ page }) => {
    await signInAs(page, "priya");
    await openIngest(page);
    const folder = page.getByRole("button", { name: new RegExp(INGEST_SCREEN.browseFolder) });
    await expect(folder).toBeVisible();
    await expect(folder).toContainText(INGEST_SCREEN.comingSoon);
    await expect(folder).toBeDisabled();
    await expect(folder).toHaveAccessibleDescription(INGEST_SCREEN.folderTooltip);
    await folder.click({ force: true });
    await expect(page.getByTestId("ingest-job")).toHaveCount(0);

    // Browsers expose a dropped folder only through the entry API, so the drop carries a directory entry.
    await page.getByTestId("drop-zone").evaluate((zone) => {
      const event = new Event("drop", { bubbles: true, cancelable: true });
      const item = { kind: "file", type: "", webkitGetAsEntry: () => ({ isDirectory: true }) };
      Object.defineProperty(event, "dataTransfer", { value: { items: [item], files: [], dropEffect: "none" } });
      zone.dispatchEvent(event);
    });
    await expect(page.getByTestId("folder-note")).toHaveText(INGEST_SCREEN.folderTooltip);
    await expect(page.getByTestId("ingest-job")).toHaveCount(0);
  });
});

test.describe("studio governance", () => {
  test("Legal removes a document: the confirm names the pieces, they are retired, and the list hides it", async ({ page }) => {
    await signInAs(page, "dana");
    await skipToPublished(page);
    await page.goto("/studio/sources/refill-procedure");
    const remove = page.getByTestId("remove-document");
    await expect(remove).toHaveAttribute("data-ready", "true");
    await remove.click();
    const dialog = page.getByTestId("remove-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("4 pieces that come only from this document will be retired.");
    await expect(dialog).toContainText("Answers stop using these pieces right away. The history is kept.");
    await dialog.getByTestId("confirm-remove").click();
    await expect(page.getByText(SOURCES_SCREEN.removedNote)).toBeVisible();
    await expect(page.getByTestId("remove-document")).toHaveCount(0);

    await page.goto("/studio/sources");
    await expect(page.getByTestId("source-row").filter({ hasText: "Refill procedure" })).toHaveCount(0);
    await page.getByTestId("toggle-removed").click();
    await expect(page.getByTestId("source-row").filter({ hasText: "Refill procedure" })).toContainText(SOURCE_BADGES.retired);

    await page.goto("/studio/library?status=retired");
    await expect(page.getByTestId("library-row").filter({ hasText: "Refilling an existing prescription" }).first()).toBeVisible();
  });

  test("the Knowledge library is the way in: an author opens a draft from it, then sees Open in editor", async ({ page }) => {
    await signInAs(page, "priya");
    await skipToPublished(page);
    // The old list address now leads to the library.
    await page.goto("/studio/units");
    await expect(page).toHaveURL(/\/studio\/library$/);
    await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Knowledge", exact: true })).toHaveCount(0);

    // Make a draft through the editor, then find it in the library by status.
    await page.goto(`/studio/units/${TIERS_ARTICLE}`);
    await page.getByLabel(EDITOR.summaryLabel, { exact: true }).fill("How tiers set what a member pays at the pharmacy.");
    await page.getByRole("button", { name: EDITOR.save }).click();
    await expect(page.getByRole("status").filter({ hasText: EDITOR.saved })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: LIBRARY_SCREEN.title })).toHaveAttribute("href", "/studio/library");

    await page.goto("/studio/library?status=draft");
    const row = page.getByTestId("library-row").filter({ hasText: "Understanding Drug Tiers and Copays" });
    await expect(row).toContainText(UNIT_BADGES.draft);
    await expect(row.getByTestId("open-in-editor")).toHaveAttribute("href", `/studio/units/${TIERS_ARTICLE}`);
    await row.getByRole("link", { name: "Understanding Drug Tiers and Copays", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/studio/library/${TIERS_ARTICLE}$`));
    await page.getByRole("link", { name: REVIEW_SCREEN.openEditor }).click();
    await expect(page).toHaveURL(new RegExp(`/studio/units/${TIERS_ARTICLE}$`));
  });

  test("an admin follows a document's unit link into the library, not into a screen it cannot open", async ({ page }) => {
    await signInAs(page, "jordan");
    await skipToPublished(page);
    await page.goto("/studio/sources/rx-pricing");
    const link = page.getByTestId("source-units").getByRole("link").first();
    await expect(link).toHaveAttribute("href", /^\/studio\/library\//);
    await link.click();
    await expect(page).toHaveURL(/\/studio\/library\/u_/);
    await expect(page.getByRole("link", { name: REVIEW_SCREEN.openEditor })).toHaveCount(0);
    // The admin sees every state in the library, read only.
    await page.goto("/studio/library");
    await expect(page.getByTestId("open-in-editor")).toHaveCount(0);
  });

  test("approved script lines are locked text until the Author starts a new draft, and intents show once", async ({ page }) => {
    await signInAs(page, "priya");
    await skipToPublished(page);
    await page.goto(`/studio/units/${DISCLAIMER}`);
    const approvers = [EDITOR.approverNames.peer, EDITOR.approverNames.legal];
    const note = (mode: "draft" | "locked" | "unlocked") => EDITOR.verbatimNote({ mode, status: mode === "draft" ? "draft" : "approved", approvers, publishedVersion: 1 });
    await expect(page.getByTestId("verbatim-help")).toHaveText(note("locked"));
    await expect(page.getByRole("textbox", { name: EDITOR.lineLabel(1), exact: true })).toHaveCount(0);
    await expect(page.locator('[data-locked="true"]').first()).toBeVisible();
    // Intent tags appear once, in the form; the AI card explains, it does not mark approval.
    await expect(page.getByTestId("intent-editor")).toHaveCount(1);
    await expect(page.locator("#panel-intents")).toHaveCount(0);
    await expect(page.locator("#panel-ai")).toContainText(SIDE_PANEL.aiTitle);
    await expect(page.locator("#panel-ai")).not.toContainText(STUDIO_COMMON.aiDraft);

    // Locking the lines again restores only the lines; another unsaved change stays.
    const usage = page.getByLabel(EDITOR.usageLabel);
    await usage.selectOption("closing");
    await page.getByTestId("start-draft").click();
    const line = page.getByRole("textbox", { name: EDITOR.lineLabel(1), exact: true });
    const approved = await line.inputValue();
    await line.fill("Changed for a moment.");
    await page.getByTestId("start-draft").click();
    await expect(page.locator('[data-locked="true"]').first()).toHaveText(approved);
    await expect(usage).toHaveValue("closing");
    await usage.selectOption("disclaimer");

    await page.getByTestId("start-draft").click();
    await expect(page.getByTestId("verbatim-help")).toHaveText(note("unlocked"));
    await line.fill("Prices quoted are estimates and may change.");
    await page.getByRole("button", { name: EDITOR.save }).click();
    await expect(page.getByRole("status").filter({ hasText: EDITOR.saved })).toBeVisible();
    await expect(page.getByRole("textbox", { name: EDITOR.lineLabel(1), exact: true })).toHaveValue("Prices quoted are estimates and may change.");
    await expect(page.getByTestId("verbatim-help")).toHaveText(note("draft"));
  });

  test("the Author keeps, removes and adds intent tags on a draft", async ({ page }) => {
    await signInAs(page, "priya");
    await skipToPublished(page);
    await page.goto(`/studio/units/${TIERS_ARTICLE}`);
    const tags = page.getByTestId("intent-editor");
    await tags.getByRole("button", { name: EDITOR.removeIntent("Understand drug tiers and copays") }).click();
    await tags.getByLabel(EDITOR.addIntentLabel).selectOption({ label: "Estimate what a prescription costs" });
    await tags.getByRole("button", { name: EDITOR.addIntent }).click();
    await page.getByRole("button", { name: EDITOR.save }).click();
    await expect(page.getByRole("status").filter({ hasText: EDITOR.saved })).toBeVisible();
    await expect(page.getByTestId("intent-editor").locator('[data-intent="rx_cost_estimate"]')).toBeVisible();
    await expect(page.getByTestId("intent-editor").locator('[data-intent="rx_drug_tiers"]')).toHaveCount(0);
    await expect(page.getByTestId("activity").locator('[data-action="unit_edited"]').first()).toBeVisible();
  });

  test("detail pages name the unit or document in the tab title, and titles are limited to 120 characters", async ({ page }) => {
    await signInAs(page, "priya");
    await skipToPublished(page);
    await page.goto(`/studio/units/${TIERS_ARTICLE}`);
    await expect(page).toHaveTitle(`Understanding Drug Tiers and Copays · ${UNITS_SCREEN.title} · Knowledge Engine`);
    await expect(page.getByLabel(EDITOR.titleLabel, { exact: true })).toHaveAttribute("maxlength", "120");
    await page.goto(`/studio/library/${TIERS_ARTICLE}`);
    await expect(page).toHaveTitle(`Understanding Drug Tiers and Copays · ${LIBRARY_SCREEN.title} · Knowledge Engine`);
    await page.goto("/studio/sources/rx-pricing");
    await expect(page).toHaveTitle(`Rx pricing · ${SOURCES_SCREEN.title} · Knowledge Engine`);
    // Its checks pass, so the document no longer says Needs attention.
    await page.goto("/studio/sources");
    const row = page.getByTestId("source-row").filter({ hasText: "Rx pricing" });
    await expect(row).toContainText("All passing");
    await expect(row).not.toContainText("Needs attention");
  });

  test("acceptance 11: an article goes draft, in review, approved by Marcus, published, with audit entries", async ({ page }) => {
    await signInAs(page, "priya");
    await skipToPublished(page);
    await editAndSubmit(
      page,
      TIERS_ARTICLE,
      EDITOR.sectionText(1),
      "Every drug on the plan's drug list is placed on a tier. The tier sets what a member pays at the pharmacy. Lower tiers cost less.",
    );

    await signInAs(page, "marcus");
    await page.goto("/studio/review");
    const row = page.getByTestId("queue-row").filter({ hasText: "Understanding Drug Tiers and Copays" });
    await expect(row).toBeVisible();
    await row.getByRole("link").click();
    await expect(page.getByTestId("approval-path")).toBeVisible();
    await expect(page.getByTestId("diff-inline")).toBeVisible();
    await decide(page, TIERS_ARTICLE);
    await publish(page);

    const activity = page.getByTestId("activity");
    for (const action of ["unit_edited", "unit_submitted", "review_approved", "unit_published"]) {
      await expect(activity.locator(`[data-action="${action}"]`).first()).toBeVisible();
    }
    await expect(page.locator('[data-testid="approval-path"] [data-stage="publish"]')).toHaveAttribute("data-state", "done");

    // History groups the events by version: the new published version carries Marcus's approval by name, and the
    // version it replaced is listed as previous.
    const published = page.locator('[data-testid="history-version"][data-status="published"]');
    await expect(published).toHaveAttribute("data-version", "2");
    await expect(published.locator('[data-action="review_approved"]')).toContainText("Marcus Reed");
    await expect(page.locator('[data-testid="history-version"][data-version="1"]')).toHaveAttribute("data-status", "previous");
  });

  test("acceptance 12: the pricing disclaimer cannot publish until Dana approves with the attestation", async ({ page }) => {
    await signInAs(page, "priya");
    await skipToPublished(page);
    await editAndSubmit(page, DISCLAIMER, EDITOR.summaryLabel, "Read this disclaimer every time you quote a drug price.");

    await signInAs(page, "marcus");
    await decide(page, DISCLAIMER);
    await page.reload();
    await expect(page.locator("#publish").getByRole("button", { name: REVIEW_SCREEN.publish, exact: true })).toHaveCount(0);
    await expect(page.getByTestId("publish-blocked")).toHaveText(REVIEW_SCREEN.publishWaiting("legal approval"));

    await signInAs(page, "dana");
    await page.goto(`/studio/review/${DISCLAIMER}`);
    const panel = page.locator("#decision");
    await panel.getByLabel(REVIEW_SCREEN.approve, { exact: true }).check();
    await panel.getByRole("button", { name: REVIEW_SCREEN.submitDecision }).click();
    await expect(panel).toContainText(REVIEW_SCREEN.attestationRequired);
    await page.reload();
    await expect(page.getByTestId("publish-blocked")).toHaveText(REVIEW_SCREEN.publishWaiting("legal approval"));

    await decide(page, DISCLAIMER, { attest: true });
    await publish(page);
    await expect(page.locator('[data-testid="approval-path"] [data-stage="legal"]')).toHaveAttribute("data-state", "done");
  });

  test("acceptance 13: the clinical article cannot publish without Lena", async ({ page }) => {
    await signInAs(page, "priya");
    await skipToPublished(page);
    await editAndSubmit(page, GENERIC_SUBSTITUTION, EDITOR.summaryLabel, "When a pharmacist may fill a brand name prescription with a generic.");

    await signInAs(page, "marcus");
    await decide(page, GENERIC_SUBSTITUTION);
    await page.reload();
    await expect(page.getByTestId("publish-blocked")).toHaveText(REVIEW_SCREEN.publishWaiting("clinical approval"));

    await signInAs(page, "dana");
    await page.goto(`/studio/review/${GENERIC_SUBSTITUTION}`);
    await expect(page.locator("#decision")).toContainText(REVIEW_SCREEN.notYourStage("clinical approval"));
    await expect(page.locator("#decision").getByRole("button", { name: REVIEW_SCREEN.submitDecision })).toHaveCount(0);

    await signInAs(page, "lena");
    await page.goto("/studio/review");
    await expect(page.getByTestId("queue-row").filter({ hasText: "Generic Substitution Policy" })).toBeVisible();
    await decide(page, GENERIC_SUBSTITUTION);
    await publish(page);
  });
});

/** Spec 7.13 drift. What a live model returns for the v2 update, scripted for the fake model in this workspace. */
const PRICING = "How much will my prescription cost?";
const fenced = (q: string) => `<question>\n${q}\n</question>`;
const TIERS_V1 =
  "Copay amounts for a 30 day supply at a preferred network pharmacy are: Tier 1 covers preferred generic drugs with a 0 dollar copay. Tier 2 covers generic drugs with a 10 dollar copay. Tier 3 covers preferred brand drugs with a 45 dollar copay. Tier 4 covers non preferred drugs with 33 percent coinsurance.";
const TIERS_INTRO =
  "Every drug on the plan's drug list is placed on a tier. The tier sets what a member pays at the pharmacy. Lower tiers hold generic drugs and cost less. Higher tiers hold brand name and specialty drugs and cost more. To find a drug's tier, search the drug list by drug name.";
const NEW_DISCLAIMER =
  "Prices quoted are estimates from your plan's drug list and can change during the year. What you pay depends on your coverage stage and the pharmacy you choose.";
const TIERS_TITLE = "Understanding Drug Tiers and Copays";
const DRIFT_RULES = [
  {
    match: [`Prompt ${DRIFT_UPDATE_PROMPT_VERSION}`, `"title":"${TIERS_TITLE}"`],
    response: {
      title: TIERS_TITLE,
      summary: "Explains how drug tiers determine member costs and lists copays by tier for preferred network pharmacies.",
      changeSummary: "Tier 2 copay changed from 10 to 15 dollars.",
      sections: [
        { heading: "How drug tiers set your cost", text: TIERS_INTRO },
        { heading: "Copay by tier", text: TIERS_V1.replace("10 dollar", "15 dollar") },
      ],
    },
  },
  {
    match: [`Prompt ${DRIFT_UPDATE_PROMPT_VERSION}`, '"type":"script"'],
    response: {
      title: "Rx Pricing Disclaimer Script",
      summary: "Disclaimer to read when quoting a drug price to a member.",
      changeSummary: "The disclaimer wording changed in the source.",
      lines: [{ id: "l1", text: NEW_DISCLAIMER }],
    },
  },
  {
    match: [`Prompt ${DRIFT_UPDATE_PROMPT_VERSION}`, '"title":"Preferred and Standard Pharmacy Pricing"'],
    response: {
      title: "Preferred and Standard Pharmacy Pricing",
      summary: "Explains the difference in drug costs between preferred network pharmacies and standard network pharmacies.",
      changeSummary: "No wording change is needed for this unit.",
      sections: [
        {
          heading: "Preferred pharmacy pricing",
          text: "Copay and coinsurance amounts apply at preferred network pharmacies. A standard network pharmacy may charge more for the same drug.",
        },
      ],
    },
  },
  {
    match: [`Prompt ${TRANSLATE_PROMPT_VERSION}`, `"title":"${TIERS_TITLE}"`],
    response: {
      title: "Cómo entender los niveles de medicamentos y los copagos",
      summary: "Explica cómo los niveles de medicamentos determinan los costos.",
      sections: [
        { heading: "Cómo los niveles de medicamentos determinan su costo", text: "Cada medicamento se ubica en un nivel." },
        { heading: "Copago por nivel", text: "El Nivel 2 cubre medicamentos genéricos con un copago de 15 dólares." },
      ],
    },
  },
  {
    match: [`Prompt ${RISK_PROMPT_VERSION}`, fenced(PRICING)],
    response: {
      tier: "R1",
      category: "none",
      confidence: 0.95,
      alternativeTier: "none",
      alternativeCategory: "none",
      expedited: false,
      rationale: "A general price question.",
    },
  },
  {
    match: ["Prompt core.v1", `ref="${TIERS_ARTICLE}@1"`, fenced(PRICING)],
    response: {
      abstain: false,
      abstainReason: "none",
      answer: "Tier 2 covers generic drugs with a 10 dollar copay.",
      citations: [{ unitId: TIERS_ARTICLE, version: 1, quote: "Tier 2 covers generic drugs with a 10 dollar copay." }],
      scriptIds: [],
      taskId: "",
    },
  },
];

test.describe("document changes (drift)", () => {
  test("uploading a new version saves it, Preview changes shows it without changing anything, and Compare and draft updates compares it", async ({ page }) => {
    test.setTimeout(120_000);
    await signInAs(page, "priya");
    await skipToPublished(page);
    const scripted = await page.request.post("/api/internal/dev/fake-ai", { data: { rules: DRIFT_RULES, retrievalMin: 0.15 } });
    expect(scripted.ok()).toBe(true);
    await openIngest(page);
    const v2 = readFileSync(path.resolve("seed", "sources", "rx-pricing-v2.md"));
    await page.getByTestId("file-input").setInputFiles({ name: "rx-pricing.md", mimeType: "text/markdown", buffer: v2 });
    const card = job(page, "rx-pricing.md");
    await expect(card).toHaveAttribute("data-status", /^(passed|warning)$/, { timeout: 60_000 });
    await expect(card).toContainText(DRIFT_COPY.versionSaved);

    await page.goto("/studio/drift");
    const apply = page.locator('[data-testid="simulate-drift"][data-source="rx-pricing"]');
    // The seed also has a saved newer version of another document, so this looks within the Rx document's entry.
    await expect(page.locator("li").filter({ has: apply }).getByText(DRIFT_SCREEN.pendingVersion(1, 2))).toBeVisible();
    await expect(page.getByTestId("drift-guide")).toContainText(DRIFT_SCREEN.guideSteps[0]);

    // Preview: the changed sections and the pieces that would be flagged, and no change is created.
    await apply.getByRole("button", { name: new RegExp(DRIFT_SCREEN.preview) }).click();
    const preview = apply.getByTestId("drift-preview");
    await expect(preview).toContainText(DRIFT_SCREEN.previewTitle(1, 2));
    const tierSection = preview.getByTestId("section-change").filter({ has: page.getByRole("heading", { name: /Copay by tier/ }) });
    await expect(tierSection.locator('[data-side="after"] ins')).toContainText("$15");
    await expect(preview.locator(`[data-testid="drift-preview-piece"][data-unit="${TIERS_ARTICLE}"]`)).toBeVisible();
    // The seed's sample change of another document is listed; nothing was created for the Rx document.
    const rxRows = page.locator('[data-testid="drift-row"][data-alert^="drift_rx-pricing"]');
    await page.reload();
    await expect(rxRows).toHaveCount(0);

    // Compare and draft updates from the preview creates the change.
    await apply.getByRole("button", { name: new RegExp(DRIFT_SCREEN.preview) }).click();
    await apply.getByTestId("preview-compare").click();
    await expect(apply.getByRole("status").filter({ hasText: DRIFT_SCREEN.simulated })).toBeVisible({ timeout: 60_000 });
    await expect(rxRows).toHaveCount(1);

    // Step 3 of the guide takes the Author to the change, where each drafted piece is opened and submitted.
    await page.reload();
    await expect(page.getByTestId("drift-guide")).toContainText(DRIFT_SCREEN.guideSteps[2]);
    await page.getByTestId("drift-guide-change").click();
    await page.waitForURL(/\/studio\/drift\/drift_rx-pricing_v2$/);
    await expect(page.getByTestId("affected-unit").first()).toBeVisible();
  });

  test("acceptance 23 and 24: the v2 update marks units stale with proposals for review; Sam sees Update pending review and Alex does not", async ({ page }) => {
    test.setTimeout(120_000);
    await signInAs(page, "priya");
    await skipToPublished(page);
    const scripted = await page.request.post("/api/internal/dev/fake-ai", { data: { rules: DRIFT_RULES, retrievalMin: 0.15 } });
    expect(scripted.ok()).toBe(true);

    await page.goto("/studio/drift");
    await expect(page.getByRole("heading", { level: 1, name: DRIFT_SCREEN.title })).toBeVisible();
    const simulate = page.locator('[data-testid="simulate-drift"][data-source="rx-pricing"]');
    await simulate.getByRole("button", { name: new RegExp(DRIFT_SCREEN.simulate) }).click();
    await expect(simulate.getByRole("status").filter({ hasText: DRIFT_SCREEN.simulated })).toBeVisible({ timeout: 60_000 });
    await expect(page.locator('[data-testid="drift-row"][data-alert^="drift_rx-pricing"]')).toHaveCount(1);
    await simulate.getByRole("link", { name: DRIFT_SCREEN.openChange }).click();
    await page.waitForURL(/\/studio\/drift\/drift_rx-pricing_v2$/);

    // The side by side source diff shows the Tier 2 change from $10 to $15 in words, not color alone.
    const tierSection = page.getByTestId("section-change").filter({ has: page.getByRole("heading", { name: /Copay by tier/ }) });
    await expect(tierSection.locator('[data-side="before"] del')).toContainText("$10");
    await expect(tierSection.locator('[data-side="after"] ins')).toContainText("$15");
    await expect(tierSection.locator('[data-change="removed"]')).toHaveText("$10");
    await expect(tierSection.locator('[data-change="added"]')).toHaveText("$15");
    await expect(page.getByTestId("section-change")).toHaveCount(2);

    // The tier article and the canonical disclaimer are stale with proposed updates waiting for the Author.
    for (const id of [TIERS_ARTICLE, DISCLAIMER]) {
      const row = page.locator(`[data-testid="affected-unit"][data-unit="${id}"]`);
      await expect(row).toHaveAttribute("data-kind", "proposed");
      await expect(row).toContainText("Stale");
      await expect(page.locator(`[data-testid="proposal"][data-unit="${id}"]`)).toBeVisible();
    }
    await expect(page.locator('[data-testid="affected-unit"][data-unit="u_rx-pricing_v1_1_es"]')).toHaveAttribute(
      "data-kind",
      "translation_proposed",
    );

    // Each waiting piece says who it waits for now: the author, until submitted.
    const tierRow = page.locator(`[data-testid="affected-unit"][data-unit="${TIERS_ARTICLE}"]`);
    await expect(tierRow.getByTestId("waiting-for")).toHaveText(DRIFT_SCREEN.waitingForPeople(DRIFT_SCREEN.waitingRoles.author, ["Priya Shah"]));

    // The proposal enters the normal review path when the Author submits it.
    await page
      .locator(`[data-testid="affected-unit"][data-unit="${TIERS_ARTICLE}"]`)
      .getByRole("link", { name: new RegExp(DRIFT_SCREEN.openUnit) })
      .click();
    await page.waitForURL(new RegExp(`/studio/units/${TIERS_ARTICLE}$`));
    await expect(page.getByTestId("drift-notice")).toContainText(DRIFT_NOTICE.stale(1));
    const submit = page.getByRole("button", { name: EDITOR.submit });
    await expect(submit).toBeEnabled();
    await submit.click();
    await expect(page.getByRole("status").filter({ hasText: EDITOR.submitted })).toBeVisible();

    // After submit the change says it waits for the peer reviewer, and the list summarises by role.
    await page.goto("/studio/drift/drift_rx-pricing_v2");
    await expect(page.locator(`[data-testid="affected-unit"][data-unit="${TIERS_ARTICLE}"]`).getByTestId("waiting-for")).toHaveText(
      DRIFT_SCREEN.waitingForPeople(DRIFT_SCREEN.waitingRoles.peer, ["Marcus Reed"]),
    );
    await page.goto("/studio/drift");
    await expect(page.locator('[data-testid="drift-row"][data-alert="drift_rx-pricing_v2"]').getByTestId("drift-waiting")).toContainText(
      DRIFT_SCREEN.withRole(1, DRIFT_SCREEN.waitingRoles.peer),
    );

    // The reviewer sees the document change on the review screen. This version is the proposal, so publishing it
    // settles the change and no confirmation is asked for.
    await signInAs(page, "marcus");
    await page.goto(`/studio/review/${TIERS_ARTICLE}`);
    await expect(page.getByTestId("review-drift")).toContainText(DRIFT_REVIEW.proposalHere);
    await expect(page.getByTestId("confirm-source-change")).toHaveCount(0);

    // While stale, Sam's answer cites the last published version and shows Update pending review.
    await signInAs(page, "sam");
    await page.goto("/advocate");
    await expect(page.getByTestId("advocate-form")).toHaveAttribute("data-ready", "true");
    await page.getByLabel(ADVOCATE_COPY.questionLabel, { exact: true }).fill(PRICING);
    await page.getByRole("button", { name: ADVOCATE_COPY.ask, exact: true }).click();
    await expect(page.getByTestId("advocate-result")).toHaveAttribute("data-state", "done", { timeout: 30_000 });
    await expect(page.getByTestId("citation").first()).toHaveAttribute("data-version", "1");
    await expect(page.getByTestId("stale-badge")).toContainText(ADVOCATE_COPY.stale);

    // Alex, the member, gets the same answer without the badge.
    await signInAs(page, "alex");
    await page.goto("/chat");
    await expect(page.getByTestId("chat-form")).toHaveAttribute("data-ready", "true");
    await page.getByLabel(MEMBER_COPY.inputLabel, { exact: true }).fill(PRICING);
    await page.getByRole("button", { name: MEMBER_COPY.send }).click();
    const turn = page.getByTestId("assistant-turn").first();
    await expect(turn).toBeVisible({ timeout: 30_000 });
    await expect(turn).toContainText("10 dollar copay");
    await expect(page.getByText(ADVOCATE_COPY.stale)).toHaveCount(0);
    await expect(page.getByTestId("stale-badge")).toHaveCount(0);
  });

  test("roles without the permission cannot simulate a source update", async ({ page }) => {
    await signInAs(page, "sam");
    const res = await page.request.post("/api/internal/drift/simulate", { data: { sourceId: "rx-pricing" } });
    expect(res.status()).toBe(403);
  });
});
