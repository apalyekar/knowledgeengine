import { expect, test, type Page } from "@playwright/test";
import published from "../../seed/generated/published.json";
import { ABSTAIN_COPY } from "../../lib/copy/answer";
import { ADVOCATE_COPY, MEMBER_COPY } from "../../lib/copy/channels";
import { DRIFT_SCREEN } from "../../lib/copy/drift";
import { EDITOR, REVIEW_SCREEN } from "../../lib/copy/studio";
import { DRIFT_UPDATE_PROMPT_VERSION } from "../../lib/prompts/driftUpdate";
import { RISK_PROMPT_VERSION } from "../../lib/prompts/risk";
import { ROUTER_PROMPT_VERSION } from "../../lib/prompts/router";
import { E2E_DEMO_PASSWORD } from "./demoPassword";

/**
 * The golden path (spec 13, Task 22), end to end in one workspace, against BASE_URL:
 *
 *   Priya ingests the Rx sample and every step reaches Result. Legal merges the duplicate it flags (live only).
 *   The governed published state is loaded. Priya submits changes, Marcus approves, Dana attests, Lena approves,
 *   and both are published. Sam asks the pricing question (citation and disclaimer), Alex asks it (same unit and
 *   version), an unanswerable question abstains, Priya applies the Rx document change, and Sam sees the stale badge.
 *
 * Two modes, detected at run time:
 * - Local (playwright.config.ts: STORE=memory, AI=fake, E2E_FAKE_SCRIPTS=1). The fake model is scripted for this
 *   workspace. The fake extractor finds no units, so the ingest part stops at Result with nothing to merge.
 * - Live (BASE_URL of a deployed service, where the scripting route answers 404). Live model output varies, so the
 *   test asserts behaviour: units are extracted, a duplicate is merged, a citation exists, the disclaimer shows,
 *   the member cites the same unit and version as the advocate, and the unanswerable question abstains. It never
 *   compares generated text.
 *
 * The demo password comes from DEMO_PASSWORD. Without it, the test only value of the local test server is used.
 * Run live with: BASE_URL=https://... DEMO_PASSWORD=... npx playwright test golden-path
 */

type SeedUnit = { published: { title: string; version: number; body: { lines?: { text: string }[] } } };
const docs = (published as unknown as { docs: Record<string, SeedUnit> }).docs;
const seedUnit = (id: string) => docs[`units/${id}`].published;

/** Published state units (seed/generated/published.json). */
const TIERS = "u_rx-pricing_v1_1_en";
const DISCLAIMER = "u_rx-pricing_v1_0_en";
const GENERIC = "u_rx-pricing_v1_3_en";
const DISCLAIMER_LINE = seedUnit(DISCLAIMER).body.lines![0].text;
const TIERS_TITLE = seedUnit(TIERS).title;

const PRICING = "How much will my prescription cost?";
const UNANSWERABLE = "Can you change my primary care doctor's office hours?";
const TIER_2 = "Tier 2 covers generic drugs with a 10 dollar copay.";
const TIERS_V1 =
  "Copay amounts for a 30 day supply at a preferred network pharmacy are: Tier 1 covers preferred generic drugs with a 0 dollar copay. Tier 2 covers generic drugs with a 10 dollar copay. Tier 3 covers preferred brand drugs with a 45 dollar copay. Tier 4 covers non preferred drugs with 33 percent coinsurance.";
const TIERS_INTRO =
  "Every drug on the plan's drug list is placed on a tier. The tier sets what a member pays at the pharmacy. Lower tiers hold generic drugs and cost less. Higher tiers hold brand name and specialty drugs and cost more. To find a drug's tier, search the drug list by drug name.";
const fenced = (q: string) => `<question>\n${q}\n</question>`;
const answer = (text: string) => ({
  abstain: false,
  abstainReason: "none",
  answer: text,
  citations: [{ unitId: TIERS, version: 1, quote: TIER_2 }],
  scriptIds: [],
  taskId: "",
});

/** Local mode only: what a live model returns on this path, scripted for the fake model in this workspace. */
const RULES = [
  {
    match: [`Prompt ${RISK_PROMPT_VERSION}`, fenced(PRICING)],
    response: { tier: "R1", category: "none", confidence: 0.95, alternativeTier: "none", alternativeCategory: "none", expedited: false, rationale: "A general price question." },
  },
  { match: [`Prompt ${ROUTER_PROMPT_VERSION}`, fenced(UNANSWERABLE)], response: { kb: "none" } },
  { match: ["Prompt core.v1", "Audience: a member", `ref="${TIERS}@1"`, fenced(PRICING)], response: answer(TIER_2) },
  {
    match: ["Prompt core.v1", `ref="${TIERS}@1"`, fenced(PRICING)],
    response: answer(`The tier sets what a member pays at the pharmacy. ${TIER_2} Tier 3 covers preferred brand drugs with a 45 dollar copay.`),
  },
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
      lines: [
        {
          id: "l1",
          text: "Prices quoted are estimates from your plan's drug list and can change during the year. What you pay depends on your coverage stage and the pharmacy you choose.",
        },
      ],
    },
  },
];

/** Live ingest and document changes call several models in turn; local fakes finish in seconds. */
const SLOW_STEP = 180_000;
const ANSWER = 60_000;

/** Keeps the guided tour closed for this browser, as for a viewer who hid it, so it never covers a control. */
async function hideTour(page: Page) {
  await page.addInitScript(() => {
    try {
      window.localStorage.setItem("answer-engine:tour-dismissed", "1");
    } catch {
      // Without storage the tour may open; on this viewport it then docks beside the content.
    }
  });
}

/** Signs in with a persona button. Switching persona keeps the workspace, because the ae_ws cookie stays. */
async function signInAs(page: Page, personaId: string) {
  await page.goto("/signin");
  const password = page.getByLabel("Demo password");
  if (await password.count()) await password.fill(process.env.DEMO_PASSWORD ?? E2E_DEMO_PASSWORD);
  await page.getByTestId(`persona-${personaId}`).filter({ visible: true }).first().click();
  await page.waitForURL((url) => !url.pathname.startsWith("/signin"));
}

/** Scripts the fake model for this workspace. Returns false where the route does not exist (a deployed build). */
async function scriptFakeModel(page: Page): Promise<boolean> {
  const res = await page.request.post("/api/internal/dev/fake-ai", { data: { rules: RULES, retrievalMin: 0.15 } });
  if (res.status() === 404) return false;
  expect(res.ok()).toBe(true);
  return true;
}

async function editAndSubmit(page: Page, unitId: string, summary: string) {
  await page.goto(`/studio/units/${unitId}`);
  await page.getByLabel(EDITOR.summaryLabel, { exact: true }).fill(summary);
  await page.getByRole("button", { name: EDITOR.save }).click();
  await expect(page.getByRole("status").filter({ hasText: EDITOR.saved })).toBeVisible();
  const submit = page.getByRole("button", { name: EDITOR.submit });
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect(page.getByRole("status").filter({ hasText: EDITOR.submitted })).toBeVisible();
}

async function approve(page: Page, unitId: string, opts: { attest?: boolean } = {}) {
  await page.goto(`/studio/review/${unitId}`);
  const panel = page.locator("#decision");
  await panel.getByLabel(REVIEW_SCREEN.approve, { exact: true }).check();
  if (opts.attest) await panel.getByLabel(REVIEW_SCREEN.attestation).check();
  await panel.getByRole("button", { name: REVIEW_SCREEN.submitDecision }).click();
  await expect(panel.getByRole("status").filter({ hasText: REVIEW_SCREEN.decided.approved })).toBeVisible();
}

/** Publishes from the review screen that approve() left open, once the last approval is in. */
async function publish(page: Page) {
  const panel = page.locator("#publish");
  await panel.getByRole("button", { name: REVIEW_SCREEN.publish, exact: true }).click();
  await expect(panel.getByRole("status").filter({ hasText: REVIEW_SCREEN.published })).toBeVisible({ timeout: ANSWER });
}

async function askAdvocate(page: Page, question: string) {
  await page.goto("/advocate");
  await expect(page.getByTestId("advocate-form")).toHaveAttribute("data-ready", "true");
  const result = page.getByTestId("advocate-result");
  await page.getByLabel(ADVOCATE_COPY.questionLabel, { exact: true }).fill(question);
  await page.getByRole("button", { name: ADVOCATE_COPY.ask, exact: true }).click();
  await expect(result).toHaveAttribute("data-asked", "1");
  await expect(result).toHaveAttribute("data-state", /done|failed/, { timeout: ANSWER });
  await expect(result).toHaveAttribute("data-state", "done");
}

test.use({ viewport: { width: 1280, height: 900 } });

test("golden path: ingest, govern, publish, answer on both channels, abstain, and a document change marks the answer stale", async ({ page }) => {
  test.setTimeout(600_000);
  await hideTour(page);

  // 1. Priya ingests the Rx sample in a fresh workspace, and every step reaches Result.
  await signInAs(page, "priya");
  const fake = await scriptFakeModel(page);
  await page.goto("/studio/ingest");
  await expect(page.getByTestId("drop-zone")).toHaveAttribute("data-ready", "true");
  await page.getByTestId("sample-rx").click();
  const card = page.locator('[data-testid="ingest-job"][data-file="rx-pricing.md"]').first();
  await expect(card).toHaveAttribute("data-status", /^(passed|warning)$/, { timeout: SLOW_STEP });
  await expect(card.locator('[data-step="result"]')).toHaveAttribute("data-status", /^(passed|warning)$/);
  await expect(card.locator('[data-step][data-status="running"], [data-step][data-status="pending"]')).toHaveCount(0);

  if (!fake) {
    // Live: the model extracts units, and Legal merges the near duplicate disclaimer that the duplicate check flags.
    await page.goto("/studio/sources/rx-pricing");
    const links = page.getByTestId("source-units").getByRole("link");
    await expect(links.first()).toBeVisible();
    const hrefs = await links.evaluateAll((as) => as.map((a) => a.getAttribute("href") ?? ""));
    const unitIds = [...new Set(hrefs.map((href) => href.split("/").at(-1) ?? "").filter((id) => id.startsWith("u_")))];
    expect(unitIds.length).toBeGreaterThan(0);

    await signInAs(page, "dana");
    let merged = 0;
    for (const id of unitIds) {
      await page.goto(`/studio/review/${id}`);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      const panel = page.locator("#merge");
      if (!(await panel.count())) continue;
      const submit = panel.getByRole("button", { name: REVIEW_SCREEN.merge });
      if (!(await submit.isEnabled())) continue;
      await submit.click();
      await expect(panel.getByRole("status").filter({ hasText: REVIEW_SCREEN.merged })).toBeVisible();
      merged++;
    }
    expect(merged, "the Rx disclaimer is a near duplicate of the call script disclaimer").toBeGreaterThan(0);
  }

  // 2. Load the governed published state (the tour's Skip to published), then take two changes through every stage.
  await signInAs(page, "priya");
  const skipped = await page.request.post("/api/internal/workspace/skip");
  expect(skipped.ok()).toBe(true);
  if (fake) expect(await scriptFakeModel(page)).toBe(true);
  await editAndSubmit(page, DISCLAIMER, "Read this disclaimer every time you quote a drug price.");
  await editAndSubmit(page, GENERIC, "When a pharmacist may fill a brand name prescription with a generic.");

  await signInAs(page, "marcus");
  await approve(page, DISCLAIMER);
  await approve(page, GENERIC);
  await page.goto(`/studio/review/${DISCLAIMER}`);
  await expect(page.getByTestId("publish-blocked")).toHaveText(REVIEW_SCREEN.publishWaiting("legal approval"));

  await signInAs(page, "dana");
  await approve(page, DISCLAIMER, { attest: true });
  await publish(page);

  await signInAs(page, "lena");
  await approve(page, GENERIC);
  await publish(page);
  await expect(page.locator('[data-testid="approval-path"] [data-stage="publish"]')).toHaveAttribute("data-state", "done");

  // 3. Sam asks the pricing question: an answer with a citation, and the pricing disclaimer to read as written.
  await signInAs(page, "sam");
  await askAdvocate(page, PRICING);
  await expect(page.getByTestId("answer-card")).toHaveAttribute("data-abstained", "false");
  const chip = page.getByTestId("citation").first();
  await expect(chip).toBeVisible();
  const citedUnit = (await chip.getAttribute("data-unit")) ?? "";
  const citedVersion = Number(await chip.getAttribute("data-version"));
  expect(citedUnit).toMatch(/^u_/);
  expect(citedVersion).toBeGreaterThan(0);
  if (fake) expect(citedUnit).toBe(TIERS);
  const disclaimer = page.locator(`[data-testid="script"][data-unit="${DISCLAIMER}"]`);
  await expect(disclaimer.getByTestId("script-line")).toHaveText([DISCLAIMER_LINE]);
  const citedTitle = docs[`units/${citedUnit}`]?.published.title;
  expect(citedTitle, "the cited unit is one of the published units").toBeTruthy();

  // 4. Alex asks the same question, and the member answer cites the same unit and version.
  await signInAs(page, "alex");
  await page.goto("/chat");
  await expect(page.getByTestId("chat-form")).toHaveAttribute("data-ready", "true");
  await page.getByLabel(MEMBER_COPY.inputLabel, { exact: true }).fill(PRICING);
  await page.getByRole("button", { name: MEMBER_COPY.send }).click();
  const turn = page.getByTestId("assistant-turn").first();
  await expect(turn).toBeVisible({ timeout: ANSWER });
  await expect(turn).toHaveAttribute("data-kind", "answer");
  await expect(turn.getByTestId("member-source").filter({ hasText: MEMBER_COPY.source(citedTitle!, citedVersion) })).toHaveCount(1);
  await expect(turn.getByTestId("verbatim")).toHaveText([DISCLAIMER_LINE]);

  // 5. A question no approved knowledge answers abstains, with no citation.
  await signInAs(page, "sam");
  await askAdvocate(page, UNANSWERABLE);
  await expect(page.getByTestId("answer-card")).toHaveAttribute("data-abstained", "true");
  await expect(page.getByTestId("answer-text")).toHaveText(ABSTAIN_COPY.advocate.en);
  await expect(page.getByTestId("citation")).toHaveCount(0);

  // 6. Priya applies the saved Rx document change.
  await signInAs(page, "priya");
  await page.goto("/studio/drift");
  const apply = page.locator('[data-testid="simulate-drift"][data-source="rx-pricing"]');
  await apply.getByRole("button", { name: new RegExp(DRIFT_SCREEN.simulate) }).click();
  await expect(apply.getByRole("status").filter({ hasText: DRIFT_SCREEN.simulated })).toBeVisible({ timeout: SLOW_STEP });

  // 7. Sam asks again: the answer cites the last published version and shows Update pending review.
  await signInAs(page, "sam");
  await askAdvocate(page, PRICING);
  await expect(page.getByTestId("answer-card")).toHaveAttribute("data-abstained", "false");
  if (fake) await expect(page.getByTestId("citation").first()).toHaveAttribute("data-version", "1");
  await expect(page.getByTestId("stale-badge").first()).toContainText(ADVOCATE_COPY.stale);
});
