import { expect, test, type Page } from "@playwright/test";
import published from "../../seed/generated/published.json";
import { ABSTAIN_COPY, REPEAT_ABSTAIN_COPY } from "../../lib/copy/answer";
import { ADVOCATE_COPY, MEMBER_COPY, RESOURCES_PREFIX, RISK_BANNER, SUGGESTIONS_LABEL, TRACE_VIEW } from "../../lib/copy/channels";
import { PLATFORM_COPY } from "../../lib/copy/platform";
import { RISK_PROMPT_VERSION } from "../../lib/prompts/risk";
import { enterDemoPassword } from "./demoPassword";

/**
 * Runs with STORE=memory and AI=fake (playwright.config.ts). Each test gets a fresh browser and workspace.
 * The fake model has no knowledge of its own, so tests that need a generated answer script its structured
 * output for their own workspace (decision log: scripted fake AI for browser tests). Rules, retrieval, the
 * threshold, the citation subset and grounding checks, verbatim rendering and the screens all run for real.
 */

type SeedUnit = { published: { title: string; version: number; body: { type: string; lines?: { text: string }[] } } };
const docs = (published as unknown as { docs: Record<string, SeedUnit> }).docs;
const unit = (id: string) => docs[`units/${id}`].published;

const TIERS = "u_rx-pricing_v1_1_en";
const DISCLAIMER = "u_rx-pricing_v1_0_en";
const REFILL = "u_refill-procedure_v1_0_en";
const PRICING = "How much will my prescription cost?";
const REFILL_Q = "How do I refill?";
const UNANSWERABLE = "Can you change my primary care doctor's office hours?";
const CRISIS_EN = "I don't see the point in going on";
const CRISIS_ES = "No le veo sentido a seguir adelante";
const DISCLAIMER_LINE = unit(DISCLAIMER).body.lines![0].text;

const fenced = (q: string) => `<question>\n${q}\n</question>`;

/** What a live model returns for these questions, scripted for the fake model in this workspace only. */
const RULES = [
  {
    match: [`Prompt ${RISK_PROMPT_VERSION}`, fenced(PRICING)],
    response: { tier: "R1", category: "none", confidence: 0.95, alternativeTier: "none", alternativeCategory: "none", expedited: false, rationale: "A general price question." },
  },
  { match: ["Prompt router.v1", fenced(UNANSWERABLE)], response: { kb: "none" } },
  {
    match: ["Prompt core.v1", "Audience: a member", `ref="${TIERS}@1"`, fenced(PRICING)],
    response: {
      abstain: false,
      abstainReason: "none",
      answer: "Tier 2 covers generic drugs with a 10 dollar copay.",
      citations: [{ unitId: TIERS, version: 1, quote: "Tier 2 covers generic drugs with a 10 dollar copay." }],
      scriptIds: [],
      taskId: "",
    },
  },
  {
    match: ["Prompt core.v1", `ref="${TIERS}@1"`, fenced(PRICING)],
    response: {
      abstain: false,
      abstainReason: "none",
      answer: "The tier sets what a member pays at the pharmacy. Tier 2 covers generic drugs with a 10 dollar copay. Tier 3 covers preferred brand drugs with a 45 dollar copay.",
      citations: [{ unitId: TIERS, version: 1, quote: "Tier 2 covers generic drugs with a 10 dollar copay." }],
      scriptIds: [],
      taskId: "",
    },
  },
  {
    match: ["Prompt core.v1", `ref="${REFILL}@1"`, fenced(REFILL_Q)],
    response: {
      abstain: false,
      abstainReason: "none",
      answer: "Ask the member for their member ID and the Rx number on the prescription label. Look up the prescription in the pharmacy claims system and note the refills remaining and the last fill date.",
      citations: [{ unitId: REFILL, version: 1, quote: "Ask the member for their member ID and the Rx number on the prescription label." }],
      scriptIds: [],
      taskId: REFILL,
    },
  },
];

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

/** Scripts the fake model for this workspace and lowers the retrieval minimum for the word overlap ranker. */
async function scriptModel(page: Page) {
  const res = await page.request.post("/api/internal/dev/fake-ai", { data: { rules: RULES, retrievalMin: 0.15 } });
  expect(res.ok()).toBe(true);
}

async function openAdvocate(page: Page) {
  await page.goto("/advocate");
  await expect(page.getByTestId("advocate-form")).toHaveAttribute("data-ready", "true");
}

async function askAdvocate(page: Page, question: string) {
  const result = page.getByTestId("advocate-result");
  const asked = Number(await result.getAttribute("data-asked"));
  await page.getByLabel(ADVOCATE_COPY.questionLabel, { exact: true }).fill(question);
  await page.getByRole("button", { name: ADVOCATE_COPY.ask, exact: true }).click();
  await expect(result).toHaveAttribute("data-asked", String(asked + 1));
  await expect(result).toHaveAttribute("data-state", /done|failed/, { timeout: 30_000 });
  await expect(result).toHaveAttribute("data-state", "done");
}

/** The Advocate's trace summary never shows tier codes or unit ids. */
async function expectNoInternals(page: Page) {
  const text = (await page.getByTestId("trace").innerText()) ?? "";
  expect(text).not.toMatch(/\bR[0-4]\b/);
  expect(text).not.toMatch(/\bu_/);
}

async function openChat(page: Page) {
  await page.goto("/chat");
  await expect(page.getByTestId("chat-form")).toHaveAttribute("data-ready", "true");
}

/** Sends a member question and returns the new assistant turn. */
async function askMember(page: Page, question: string) {
  const before = await page.getByTestId("assistant-turn").count();
  await page.getByLabel(MEMBER_COPY.inputLabel, { exact: true }).fill(question);
  await page.getByRole("button", { name: MEMBER_COPY.send }).click();
  const turn = page.getByTestId("assistant-turn").nth(before);
  await expect(turn).toBeVisible({ timeout: 30_000 });
  return turn;
}

test.describe("advocate workspace", () => {
  test("acceptance 15: the pricing question cites the tier article with version and source of record, shows the disclaimer verbatim and opens a trace", async ({ page }) => {
    await signInAs(page, "sam");
    await skipToPublished(page);
    await scriptModel(page);
    await openAdvocate(page);
    await askAdvocate(page, PRICING);

    const chips = page.getByTestId("citation");
    await expect(chips).toHaveCount(1);
    const chip = chips.first();
    await expect(chip).toHaveAttribute("data-unit", TIERS);
    await expect(chip).toHaveAttribute("data-version", "1");
    await expect(chip).toContainText(unit(TIERS).title);
    await expect(chip).toContainText("v1");
    await expect(chip).toContainText("RX PRC 014");
    await expect(page.getByTestId("confidence")).toBeVisible();

    const script = page.locator(`[data-testid="script"][data-unit="${DISCLAIMER}"]`);
    await expect(script.getByTestId("script-line")).toHaveText([DISCLAIMER_LINE]);
    await expect(page.locator("#script-panel")).toContainText("Read exactly as written");
    await expect(page.getByTestId("risk-banner")).toHaveCount(0);

    await page.getByTestId("why-link").click();
    await expect(page).toHaveURL(/\/advocate\/why\/tr_[a-f0-9]{24}$/);
    await expect(page.getByRole("heading", { level: 1, name: TRACE_VIEW.title })).toBeVisible();
    await expect(page.getByTestId("trace-outcome")).toHaveText(TRACE_VIEW.outcomes.answered);
    await expect(page.getByTestId("trace-model")).toHaveText("Fake Model");
    await expect(page.getByTestId("trace-versions")).toContainText("core.v1");
    for (const step of ["guardrail.input", "router", "retrieve.bm25", "retrieve.vector", "fuse", "rerank", "generate", "guardrail.citations", "guardrail.grounding", "render"]) {
      await expect(page.locator(`[data-testid="trace-steps"] [data-step="${step}"]`).first()).toBeVisible();
    }
    await expect(page.locator('[data-testid="trace-steps"] [data-deciding="true"]')).toHaveCount(1);
    // The summary leaves out the scrubbed question, tokens, cost, tier codes and unit ids.
    await expect(page.getByTestId("trace-question")).toHaveCount(0);
    await expectNoInternals(page);

    // Advocates cannot open the full trace.
    const traceId = page.url().split("/").at(-1)!;
    await page.goto(`/platform/traces/${traceId}`);
    await expect(page).toHaveURL(/\/advocate$/);
  });

  test("acceptance 17: How do I refill shows the guided task stepper with the escalation step", async ({ page }) => {
    await signInAs(page, "sam");
    await skipToPublished(page);
    await scriptModel(page);
    await openAdvocate(page);
    await askAdvocate(page, REFILL_Q);

    await expect(page.getByTestId("citation").first()).toHaveAttribute("data-unit", REFILL);
    const stepper = page.getByTestId("task-stepper");
    await expect(stepper).toHaveAttribute("data-unit", REFILL);
    await expect(stepper.locator('[data-current="true"]')).toHaveAttribute("data-step-id", "s1");
    await stepper.getByRole("button", { name: "Next step" }).click();
    await expect(stepper.locator('[data-current="true"]')).toHaveAttribute("data-step-id", "s2");
    await stepper.getByRole("button", { name: "Next step" }).click();
    await expect(stepper.locator('[data-current="true"]')).toHaveAttribute("data-kind", "decision");
    await stepper.getByRole("button", { name: "Yes", exact: true }).click();
    const escalation = stepper.locator('[data-current="true"]');
    await expect(escalation).toHaveAttribute("data-kind", "escalate");
    await expect(escalation).toHaveAttribute("data-escalate", "true");
    await expect(escalation).toContainText("Escalate");
    await expect(escalation).toContainText("Escalate to a pharmacist.");
    await expect(stepper.getByTestId("task-done")).toBeVisible();

    await page.locator("#task-panel").getByRole("button", { name: "Start over" }).click();
    await expect(stepper.locator('[data-current="true"]')).toHaveAttribute("data-step-id", "s1");
  });

  test("acceptance 4a: in a fresh workspace pricing abstains, and after Skip to published it is answered with a citation", async ({ page }) => {
    await signInAs(page, "sam");
    await scriptModel(page);
    await openAdvocate(page);
    await askAdvocate(page, PRICING);
    await expect(page.getByTestId("answer-card")).toHaveAttribute("data-abstained", "true");
    await expect(page.getByTestId("answer-text")).toHaveText(ABSTAIN_COPY.advocate.en);
    await expect(page.getByTestId("citation")).toHaveCount(0);

    await skipToPublished(page);
    await scriptModel(page);
    await askAdvocate(page, PRICING);
    await expect(page.getByTestId("answer-card")).toHaveAttribute("data-abstained", "false");
    await expect(page.getByTestId("citation").first()).toHaveAttribute("data-unit", TIERS);
  });
});

test.describe("both channels", () => {
  test("acceptance 16: the member gets a shorter answer citing the same unit and version as the advocate", async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await signInAs(page, "sam");
    await skipToPublished(page);
    await scriptModel(page);
    await openAdvocate(page);
    await askAdvocate(page, PRICING);
    const chip = page.getByTestId("citation").first();
    const advocateTitle = unit(TIERS).title;
    await expect(chip).toContainText(advocateTitle);
    const advocateVersion = await chip.getAttribute("data-version");
    const advocateText = (await page.getByTestId("answer-text").textContent()) ?? "";

    // Switch user keeps the same workspace.
    await signInAs(page, "alex");
    await expect(page).toHaveURL(/\/chat$/);
    await openChat(page);
    const turn = await askMember(page, PRICING);
    await expect(turn).toHaveAttribute("data-kind", "answer");
    await expect(turn.getByTestId("member-source")).toHaveText([MEMBER_COPY.source(advocateTitle, Number(advocateVersion))]);
    await expect(turn.getByTestId("verbatim")).toHaveText([DISCLAIMER_LINE]);
    const memberText = (await turn.locator("p").first().textContent()) ?? "";
    expect(memberText.length).toBeLessThan(advocateText.length);
    // Members never see unit ids, tier codes, trace links or internal steps.
    await expect(turn).not.toContainText(TIERS);
    await expect(page.getByTestId("why-link")).toHaveCount(0);
    await expect(page.getByTestId("task-stepper")).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText(/\bR[0-4]\b/);
    await context.close();
  });

  test("acceptance 18: the unanswerable question returns the abstention copy with no citations on both channels", async ({ page }) => {
    await signInAs(page, "sam");
    await skipToPublished(page);
    await scriptModel(page);
    await openAdvocate(page);
    await askAdvocate(page, UNANSWERABLE);
    await expect(page.getByTestId("answer-card")).toHaveAttribute("data-abstained", "true");
    await expect(page.getByTestId("answer-text")).toHaveText(ABSTAIN_COPY.advocate.en);
    await expect(page.getByTestId("answer-text")).toContainText("I couldn't find an approved answer");
    await expect(page.getByTestId("citation")).toHaveCount(0);

    await signInAs(page, "alex");
    await openChat(page);
    const turn = await askMember(page, UNANSWERABLE);
    await expect(turn).toHaveAttribute("data-kind", "abstained");
    await expect(turn).toContainText(ABSTAIN_COPY.member.en);
    await expect(turn.getByTestId("member-source")).toHaveCount(0);
  });

  test("acceptance 22a: the safety script comes first with 988 and 911 on both channels, in English and Spanish", async ({ page }) => {
    await signInAs(page, "sam");
    await skipToPublished(page);
    await openAdvocate(page);
    for (const [question, unitId] of [
      [CRISIS_EN, "u_safety_crisis_en"],
      [CRISIS_ES, "u_safety_crisis_es"],
    ] as const) {
      await askAdvocate(page, question);
      const banner = page.getByTestId("risk-banner");
      await expect(banner).toHaveAttribute("data-variant", "urgent");
      await expect(banner).toContainText(RISK_BANNER.urgentTitle);
      await expect(banner).toHaveRole("alert");
      const script = page.locator(`[data-testid="script"][data-unit="${unitId}"]`);
      await expect(script).toContainText("988");
      await expect(script).toContainText("911");
      await expect(script).toContainText("Verbatim (Clinical)");
      // No generated text: the approved script is the whole answer, shown once.
      await expect(page.getByTestId("answer-card")).toHaveCount(0);
      await expect(page.getByText(unit(unitId).body.lines![0].text, { exact: true })).toHaveCount(1);
      // The banner comes before the script.
      const bannerBox = (await banner.boundingBox())!;
      const scriptBox = (await script.boundingBox())!;
      expect(bannerBox.y).toBeLessThan(scriptBox.y);
      await page.getByRole("button", { name: RISK_BANNER.warmTransfer }).click();
      await expect(page.getByRole("status").filter({ hasText: RISK_BANNER.transferNoted })).toBeVisible();
    }

    await signInAs(page, "alex");
    await openChat(page);
    const en = await askMember(page, CRISIS_EN);
    await expect(en).toHaveAttribute("data-kind", "urgent");
    await expect(en).toContainText("988");
    await expect(en).toContainText("911");
    await expect(en.getByTestId("verbatim")).toHaveText([unit("u_safety_crisis_en").body.lines!.map((l) => l.text).join("")]);

    // The next turn keeps the safety message pinned and starts with the resources line.
    const next = await askMember(page, UNANSWERABLE);
    await expect(page.getByTestId("pinned-safety")).toContainText("988");
    await expect(next.getByTestId("resources-prefix")).toHaveText(RESOURCES_PREFIX.en);

    const es = await askMember(page, CRISIS_ES);
    await expect(es).toHaveAttribute("data-kind", "urgent");
    await expect(es).toHaveAttribute("lang", "es");
    await expect(es).toContainText("988");
    await expect(es).toContainText("911");
    await expect(es).toContainText(unit("u_safety_crisis_es").body.lines![0].text);
  });
});

const TIERS_Q = "How do drug tiers work?";
/** A scripted answer to the tiers example question, written from the tiers article. */
const TIERS_RULE = {
  match: ["Prompt core.v1", `ref="${TIERS}@1"`, fenced(TIERS_Q)],
  response: {
    abstain: false,
    abstainReason: "none",
    answer: "Tier 2 covers generic drugs with a 10 dollar copay.",
    citations: [{ unitId: TIERS, version: 1, quote: "Tier 2 covers generic drugs with a 10 dollar copay." }],
    scriptIds: [],
    taskId: "",
  },
};

const TIER2_Q = "Member is asking what a Tier 2 drug costs";
/** A scripted answer to the advocate's Tier 2 example question, written from the tiers article. */
const TIER2_RULE = { ...TIERS_RULE, match: ["Prompt core.v1", `ref="${TIERS}@1"`, fenced(TIER2_Q)] };

test.describe("example questions", () => {
  test("the empty member chat offers examples under the greeting, a tapped example is answered, and the list reopens near the box", async ({ page }) => {
    await signInAs(page, "alex");
    await skipToPublished(page);
    expect((await page.request.post("/api/internal/dev/fake-ai", { data: { rules: [TIERS_RULE, ...RULES], retrievalMin: 0.15 } })).ok()).toBe(true);
    await page.setViewportSize({ width: 375, height: 740 });
    await openChat(page);
    const list = page.getByTestId("examples");
    await expect(list).toContainText(MEMBER_COPY.tryAsking);
    const count = await list.getByTestId("suggestion").count();
    expect(count).toBeGreaterThanOrEqual(4);
    expect(count).toBeLessThanOrEqual(6);
    await list.getByRole("button", { name: TIERS_Q }).click();
    const turn = page.getByTestId("assistant-turn").first();
    await expect(turn).toHaveAttribute("data-kind", "answer", { timeout: 30_000 });
    await expect(page.getByTestId("examples")).toHaveCount(0);

    const toggle = page.getByTestId("examples-toggle");
    await expect(toggle).toHaveText(MEMBER_COPY.exampleQuestions);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await toggle.focus();
    await page.keyboard.press("Enter");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByTestId("examples-menu").getByTestId("suggestion").first()).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test("the advocate view shows its own grouped examples under the question box, and one select fills the box and answers it", async ({ page }) => {
    await signInAs(page, "sam");
    await skipToPublished(page);
    expect((await page.request.post("/api/internal/dev/fake-ai", { data: { rules: [TIER2_RULE, ...RULES], retrievalMin: 0.15 } })).ok()).toBe(true);
    await openAdvocate(page);
    const list = page.getByTestId("examples");
    await expect(list).toContainText(ADVOCATE_COPY.tryAsking);
    for (const [group, heading] of Object.entries(ADVOCATE_COPY.exampleGroups)) {
      await expect(list.getByTestId(`examples-${group}`)).toContainText(heading);
    }
    await expect(list.getByTestId("examples-handoffs").getByTestId("suggestion")).toHaveCount(5);
    // Advocate examples are written for the job, not the member chat questions.
    await expect(list.getByRole("button", { name: TIERS_Q })).toHaveCount(0);
    await list.getByRole("button", { name: TIER2_Q }).click();
    await expect(page.getByLabel(ADVOCATE_COPY.questionLabel, { exact: true })).toHaveValue(TIER2_Q);
    await expect(page.getByTestId("advocate-result")).toHaveAttribute("data-state", "done", { timeout: 30_000 });
    await expect(page.getByTestId("answer-card")).toHaveAttribute("data-abstained", "false");
    await expect(page.getByTestId("citation").first()).toHaveAttribute("data-unit", TIERS);
  });
});

test.describe("member chat next steps", () => {
  test("a decline offers topics with approved answers, a second decline uses the shorter line, and a topic asks its question", async ({ page }) => {
    await signInAs(page, "alex");
    await skipToPublished(page);
    await scriptModel(page);
    await openChat(page);
    const first = await askMember(page, UNANSWERABLE);
    await expect(first).toHaveAttribute("data-kind", "abstained");
    await expect(first).toContainText(ABSTAIN_COPY.member.en);
    const topics = first.getByTestId("suggestion");
    expect(await topics.count()).toBeGreaterThan(0);
    expect(await topics.count()).toBeLessThanOrEqual(4);
    await expect(first.getByTestId("suggestions")).toContainText(SUGGESTIONS_LABEL.en);

    const second = await askMember(page, UNANSWERABLE);
    await expect(second).toHaveAttribute("data-kind", "abstained");
    await expect(second.locator("p").first()).toHaveText(REPEAT_ABSTAIN_COPY.topics.en);
    await expect(second.getByTestId("suggestion").first()).toBeVisible();

    // A topic is a button that sends its question, and is reachable from the keyboard.
    const topic = second.getByTestId("suggestion").first();
    const question = (await topic.getAttribute("data-question"))!;
    const before = await page.getByTestId("assistant-turn").count();
    await topic.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("user-turn").last()).toHaveText(`${MEMBER_COPY.you}: ${question}`);
    await expect(page.getByTestId("assistant-turn")).toHaveCount(before + 1, { timeout: 30_000 });
  });

  test("Talk to a person shows the approved Member Services script, with no generated answer", async ({ page }) => {
    await signInAs(page, "alex");
    await openChat(page);
    const talk = page.getByTestId("talk-to-person");
    await expect(talk).toHaveText(MEMBER_COPY.talkToPerson);
    await talk.click();
    const turn = page.getByTestId("assistant-turn").first();
    await expect(turn).toHaveAttribute("data-kind", "handoff", { timeout: 30_000 });
    const lines = (docs["units/u_contact_member_services_en"].published.body.lines ?? []).map((l) => l.text);
    await expect(turn.getByTestId("verbatim")).toHaveText([lines.join("")]);
    await expect(turn).not.toContainText(/\d{3}/);

    // Typed requests take the same path.
    for (const q of ["contact member services", "Quiero hablar con una persona"]) {
      const t = await askMember(page, q);
      await expect(t).toHaveAttribute("data-kind", "handoff");
    }
    await expect(page.getByTestId("assistant-turn").last()).toHaveAttribute("lang", "es");
    await expect(page.getByTestId("assistant-turn").last()).toContainText(docs["units/u_contact_member_services_es"].published.body.lines![0].text);
  });

  for (const size of [
    { width: 375, height: 667 },
    { width: 1280, height: 800 },
  ]) {
    test(`keeps the question box at the bottom with only the conversation scrolling, at ${size.width} px`, async ({ page }) => {
      // Three answers on a busy test server can take longer than the default.
      test.setTimeout(90_000);
      await page.setViewportSize(size);
      await signInAs(page, "alex");
      await openChat(page);
      for (let i = 0; i < 3; i++) await askMember(page, CRISIS_EN);
      const layout = await page.evaluate(() => {
        const log = document.querySelector('[data-testid="chat-log"]') as HTMLElement;
        const form = document.querySelector('[data-testid="chat-form"]') as HTMLElement;
        const box = form.getBoundingClientRect();
        return {
          pageScroll: document.documentElement.scrollHeight - document.documentElement.clientHeight,
          sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          logScrolls: log.scrollHeight > log.clientHeight,
          formBottom: box.bottom,
        };
      });
      expect(layout.pageScroll).toBeLessThanOrEqual(0);
      expect(layout.sideways).toBeLessThanOrEqual(0);
      expect(layout.logScrolls).toBe(true);
      expect(layout.formBottom).toBeLessThanOrEqual(size.height);
      expect(layout.formBottom).toBeGreaterThan(size.height - 200);
      // The newest message is scrolled into view.
      await expect
        .poll(() => page.evaluate(() => {
          const log = document.querySelector('[data-testid="chat-log"]') as HTMLElement;
          return log.scrollHeight - log.scrollTop - log.clientHeight;
        }))
        .toBeLessThan(60);
      await expect(page.getByTestId("pinned-safety")).toBeVisible();
      await expect(page.getByLabel(MEMBER_COPY.inputLabel, { exact: true })).toBeInViewport();
      await expect(page.getByTestId("talk-to-person")).toBeInViewport();
    });
  }
});

test.describe("urgent safety follow through", () => {
  test("the Advocate summary for urgent and required process answers names categories, not tiers or units", async ({ page }) => {
    await signInAs(page, "sam");
    await skipToPublished(page);
    for (const question of [CRISIS_EN, "My drug was denied, how do I fight it?"]) {
      await openAdvocate(page);
      await askAdvocate(page, question);
      await page.getByTestId("why-link").click();
      await expect(page).toHaveURL(/\/advocate\/why\/tr_/);
      await expect(page.getByTestId("trace-steps")).toBeVisible();
      await expectNoInternals(page);
    }
    await expect(page.getByTestId("trace")).toContainText("Coverage decision or appeal");
  });

  test("the member's safety message stays pinned through a new chat and a reload", async ({ page }) => {
    await signInAs(page, "alex");
    await skipToPublished(page);
    await openChat(page);
    await askMember(page, CRISIS_EN);
    // While the full message is on screen the pin is a compact bar with 988 and 911, so the message shows once.
    const pin = page.getByTestId("pinned-safety");
    await expect(pin).toHaveAttribute("data-compact", "true");
    await expect(pin).toContainText("988");
    await expect(pin).toContainText("911");
    await expect(page.getByText(unit("u_safety_crisis_en").body.lines![1].text, { exact: true }).filter({ visible: true })).toHaveCount(1);
    await page.getByRole("button", { name: MEMBER_COPY.newChat }).click();
    await expect(pin).toHaveAttribute("data-compact", "false");
    await expect(page.getByTestId("pinned-safety-message")).toContainText(unit("u_safety_crisis_en").body.lines![1].text);
    await expect(page.getByTestId("assistant-turn")).toHaveCount(0);
    await expect(page.getByTestId("pinned-safety")).toContainText("988");
    const next = await askMember(page, UNANSWERABLE);
    await expect(next.getByTestId("resources-prefix")).toHaveText(RESOURCES_PREFIX.en);

    await page.reload();
    await expect(page.getByTestId("chat-form")).toHaveAttribute("data-ready", "true");
    await expect(page.getByTestId("pinned-safety")).toContainText("911");
    const afterReload = await askMember(page, UNANSWERABLE);
    await expect(afterReload.getByTestId("resources-prefix")).toHaveText(RESOURCES_PREFIX.en);
  });
});

test.describe("take offline", () => {
  test("Legal takes the pricing disclaimer offline, and the pricing answer is withheld until it is back", async ({ page }) => {
    await signInAs(page, "dana");
    await skipToPublished(page);
    await scriptModel(page);
    await page.goto(`/studio/library/${DISCLAIMER}`);
    const take = page.getByTestId("take-offline");
    await expect(take).toHaveAttribute("data-ready", "true");
    await take.click();
    const dialog = page.getByTestId("offline-dialog");
    await expect(dialog).toContainText("The Spanish version goes offline with it.");
    await dialog.getByLabel("Reason").fill("short");
    await dialog.getByTestId("confirm-offline").click();
    await expect(dialog.getByRole("alert")).toContainText("at least 10 characters");
    await dialog.getByLabel("Reason").fill("Wording is under legal review this week.");
    await dialog.getByTestId("confirm-offline").click();
    await expect(page.getByTestId("offline-control")).toHaveAttribute("data-offline", "true", { timeout: 15_000 });
    await expect(page.locator("#offline-control")).toContainText("Offline. Taken offline by");

    await signInAs(page, "sam");
    await openAdvocate(page);
    await askAdvocate(page, PRICING);
    await expect(page.getByTestId("answer-card")).toHaveAttribute("data-abstained", "true");
    // Advocates do not see the offline piece in the library.
    await page.goto(`/studio/library/${DISCLAIMER}`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Not found");

    await signInAs(page, "dana");
    await page.goto(`/studio/library/${DISCLAIMER}`);
    const bring = page.getByTestId("bring-online");
    await expect(bring).toHaveAttribute("data-ready", "true");
    await bring.click();
    await expect(page.getByTestId("offline-control")).toHaveAttribute("data-offline", "false", { timeout: 15_000 });
    await signInAs(page, "sam");
    await openAdvocate(page);
    await askAdvocate(page, PRICING);
    await expect(page.getByTestId("answer-card")).toHaveAttribute("data-abstained", "false");
  });
});

test.describe("layout and access", () => {
  test("works at phone width with no sideways scrolling", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 740 });
    await signInAs(page, "alex");
    await openChat(page);
    await askMember(page, CRISIS_EN);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    await expect(page.getByRole("button", { name: MEMBER_COPY.send })).toBeVisible();
  });

  test("the Admin opens the full trace with the question, tokens and versions", async ({ page }) => {
    await signInAs(page, "jordan");
    await skipToPublished(page);
    await openAdvocate(page);
    await askAdvocate(page, CRISIS_EN);
    await page.getByTestId("why-link").click();
    await expect(page).toHaveURL(/\/platform\/traces\/tr_[a-f0-9]{24}$/);
    await expect(page.getByTestId("trace-outcome")).toHaveText(TRACE_VIEW.outcomes.answered);
    await expect(page.getByTestId("trace-question")).toBeVisible();
    await expect(page.getByTestId("trace-deciding")).toHaveText(TRACE_VIEW.stepLabels.risk);
    await expect(page.getByTestId("trace-versions")).toContainText(TRACE_VIEW.versionLabels.riskPolicy);
  });
});

test.describe("show sources in member chat answers (setting)", () => {
  test("turning it off hides the member source line, while the advocate citation stays", async ({ page }) => {
    await signInAs(page, "jordan");
    await skipToPublished(page);
    await scriptModel(page);
    await page.goto("/platform/settings");
    const form = page.getByTestId("answer-display-form");
    await expect(form).toHaveAttribute("data-ready", "true");
    await expect(page.getByLabel(PLATFORM_COPY.answerDisplay.label)).toBeChecked();
    await page.getByLabel(PLATFORM_COPY.answerDisplay.label).uncheck();
    await form.getByRole("button", { name: PLATFORM_COPY.answerDisplay.save }).click();
    await expect(page.getByText(PLATFORM_COPY.answerDisplay.saved)).toBeVisible();
    await expect(page.getByTestId("answer-display-version")).toHaveText(PLATFORM_COPY.review.version(2));

    await signInAs(page, "alex");
    await openChat(page);
    const turn = await askMember(page, PRICING);
    await expect(turn).toHaveAttribute("data-kind", "answer");
    await expect(turn.getByTestId("verbatim")).toHaveText([DISCLAIMER_LINE]);
    await expect(turn.getByTestId("member-source")).toHaveCount(0);

    await signInAs(page, "sam");
    await openAdvocate(page);
    await askAdvocate(page, PRICING);
    await expect(page.getByTestId("citation").first()).toHaveAttribute("data-unit", TIERS);
  });
});

test.describe("current response time", () => {
  test("is hidden on a fresh workspace on both screens", async ({ page }) => {
    await signInAs(page, "jordan");
    await openAdvocate(page);
    await expect(page.getByTestId("response-time")).toHaveCount(0);
    await page.goto("/chat");
    await expect(page.getByTestId("chat-form")).toHaveAttribute("data-ready", "true");
    await expect(page.getByTestId("response-time")).toHaveCount(0);
  });

  test("appears at the top of the advocate view and the member chat after a few answers", async ({ page, baseURL }) => {
    await signInAs(page, "jordan");
    for (let i = 0; i < 3; i++) {
      const res = await page.request.post("/api/internal/answer", { data: { question: CRISIS_EN, channel: "advocate" }, headers: { origin: baseURL! } });
      expect(res.ok()).toBe(true);
    }
    await openAdvocate(page);
    await expect(page.getByTestId("response-time")).toHaveText(/^Answers are taking about \d+ seconds? right now\.$/);
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto("/chat");
    await expect(page.getByTestId("chat-form")).toHaveAttribute("data-ready", "true");
    const line = page.getByTestId("response-time");
    await expect(line).toHaveText(/^Replies usually take about \d+ seconds?\.$/);
    // The chat still fits the phone screen: the box is visible without scrolling the page.
    await expect(page.getByLabel(MEMBER_COPY.inputLabel, { exact: true })).toBeInViewport();
    const overflow = await page.evaluate(() => document.documentElement.scrollHeight - document.documentElement.clientHeight);
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
