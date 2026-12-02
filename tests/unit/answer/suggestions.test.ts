import { readFileSync } from "node:fs";
import path from "node:path";
import { followsDecline, repeatAbstainMessage } from "@/lib/answer/abstain";
import { buildExamples, buildSuggestions, MAX_EXAMPLES, MAX_SUGGESTIONS } from "@/lib/answer/suggestions";
import { ABSTAIN_COPY, REPEAT_ABSTAIN_COPY } from "@/lib/copy/answer";
import type { Intent, RiskPolicy, Unit } from "@/lib/domain/schemas";
import type { UnitWithId } from "@/lib/retrieval/cache";
import { unit as makeUnit } from "../governance/helpers";

const policy = JSON.parse(readFileSync(path.join(process.cwd(), "seed", "riskPolicy.json"), "utf8")) as RiskPolicy;

type IntentRow = Intent & { id: string };
const intent = (id: string, domain: string, exampleQuestions: string[]): IntentRow => ({
  id,
  domain,
  topic: "t",
  subtopic: "s",
  label: id,
  exampleQuestions,
});

/** A published, live piece. */
function piece(id: string, over: Partial<Unit> & { title: string; text?: string }): UnitWithId {
  const { text, ...rest } = over;
  const u = makeUnit({ ...rest, status: "approved", retrievable: true, servingState: "live" });
  const body = u.type === "task" ? { type: "task" as const, trigger: "t", inputs: [], steps: [] } : { type: "article" as const, sections: [{ heading: "h", text: text ?? over.title }] };
  return {
    ...u,
    id,
    body,
    published: {
      version: 1,
      title: over.title,
      summary: "",
      body,
      approvedTextHash: null,
      embedding: [],
      publishedAt: "2026-01-01T00:00:00.000Z",
      publishedBy: "marcus",
    } as unknown as Unit["published"],
  } as UnitWithId;
}

const INTENTS: IntentRow[] = [
  intent("rx_tiers", "Pharmacy", ["How do drug tiers work?", "¿Qué es un nivel de medicamento?"]),
  intent("rx_refill", "Pharmacy", ["How do I refill?", "Can I refill my prescription early?"]),
  intent("ms_card", "Member services", ["I lost my member card.", "Perdí mi tarjeta de miembro."]),
  intent("ms_pharmacy", "Member services", ["How do I find a network pharmacy?"]),
  intent("ms_appeal", "Member services", ["My drug was denied, how do I fight it?"]),
  intent("ms_docs", "Member services", []),
];

const UNITS: UnitWithId[] = [
  piece("u_tiers_en", { title: "Drug tiers and copays", intentIds: ["rx_tiers"], kb: "pharmacy", text: "A drug tier sets the copay." }),
  piece("u_tiers_es", { title: "Niveles de medicamentos", intentIds: ["rx_tiers"], kb: "pharmacy", language: "es", text: "El nivel fija el copago." }),
  piece("u_refill_task_en", { title: "Refill a prescription for a member", type: "task", intentIds: ["rx_refill"], kb: "pharmacy" }),
  piece("u_refill_art_en", { title: "Why a refill may not go through", intentIds: ["rx_refill"], kb: "pharmacy", text: "It may be too soon to refill the prescription early." }),
  piece("u_card_en", { title: "Replacing a lost member ID card", intentIds: ["ms_card"], kb: "member_services", text: "If you lost your member card, ask for a new card." }),
  piece("u_card_es", { title: "Cómo reemplazar una tarjeta de miembro perdida", intentIds: ["ms_card"], kb: "member_services", language: "es", text: "Si perdió su tarjeta de miembro, pida una nueva." }),
  piece("u_pharm_en", { title: "Finding a network pharmacy", intentIds: ["ms_pharmacy"], kb: "member_services", text: "Find a network pharmacy with the pharmacy finder." }),
  piece("u_appeal_en", { title: "Appeal a coverage decision", intentIds: ["ms_appeal"], kb: "member_services", text: "How to fight a denied drug." }),
  piece("u_docs_en", { title: "Getting your plan documents", intentIds: ["ms_docs"], kb: "member_services", text: "Plan documents." }),
];

const build = (over: Partial<Parameters<typeof buildSuggestions>[0]> = {}) =>
  buildSuggestions({ intents: INTENTS, units: UNITS, language: "en", channel: "member", policy, ...over });

describe("buildSuggestions", () => {
  it("offers at most four topics, alternating knowledge bases, with taxonomy example questions first", () => {
    const s = build();
    expect(s.length).toBe(MAX_SUGGESTIONS);
    expect(s.map((x) => x.label)).toEqual(["Drug tiers and copays", "Replacing a lost member ID card", "Why a refill may not go through", "Finding a network pharmacy"]);
    expect(s[0].question).toBe("How do drug tiers work?");
  });

  it("pairs a title with the example question that shares the most words with the piece", () => {
    const refill = build().find((x) => x.label === "Why a refill may not go through");
    expect(refill?.question).toBe("Can I refill my prescription early?");
  });

  it("never offers an example question the policy hands to a person, and sends the title when no example fits", () => {
    const s = build({ preferKb: "member_services" });
    expect(s.map((x) => x.question)).not.toContain("My drug was denied, how do I fight it?");
    expect(s[0].label).toBe("Replacing a lost member ID card");
    const all = buildSuggestions({ intents: INTENTS.filter((i) => i.id.startsWith("ms_")), units: UNITS, language: "en", channel: "member", policy });
    // Its title names a required process too, so the appeal topic is not offered at all.
    expect(all.find((x) => x.label === "Appeal a coverage decision")).toBeUndefined();
    expect(all.find((x) => x.label === "Getting your plan documents")?.question).toBe("Getting your plan documents");
    // Example questions come before titles.
    expect(all.slice(0, 2).every((x) => x.question !== x.label)).toBe(true);
  });

  it("points members only at articles and advocates at articles and guided tasks", () => {
    const tasksOnly = UNITS.filter((u) => u.id !== "u_refill_art_en");
    const intents = INTENTS.filter((i) => i.id === "rx_refill");
    expect(buildSuggestions({ intents, units: tasksOnly, language: "en", channel: "member", policy })).toEqual([]);
    expect(buildSuggestions({ intents, units: tasksOnly, language: "en", channel: "advocate", policy }).map((x) => x.label)).toEqual(["Refill a prescription for a member"]);
  });

  it("uses only pieces and example questions in the asked language", () => {
    const s = build({ language: "es" });
    expect(s.map((x) => x.label)).toEqual(["Niveles de medicamentos", "Cómo reemplazar una tarjeta de miembro perdida"]);
    expect(s.map((x) => x.question)).toEqual(["¿Qué es un nivel de medicamento?", "Perdí mi tarjeta de miembro."]);
  });

  it("leaves out pieces that are offline, retired or not retrievable", () => {
    const units = UNITS.map((u) =>
      u.id === "u_tiers_en" ? { ...u, offline: { by: "dana", role: "legal", at: "2026-01-01T00:00:00.000Z", reason: "Under review this week." } } : u.id === "u_card_en" ? { ...u, retrievable: false } : u,
    ) as UnitWithId[];
    const labels = build({ units }).map((x) => x.label);
    expect(labels).not.toContain("Drug tiers and copays");
    expect(labels).not.toContain("Replacing a lost member ID card");
  });

  it("returns nothing when there is no approved content", () => {
    expect(build({ units: [] })).toEqual([]);
  });
});

describe("followsDecline", () => {
  it("is true only when the latest turn is the engine's decline", () => {
    expect(followsDecline([{ role: "assistant", text: ABSTAIN_COPY.member.en }])).toBe(true);
    expect(followsDecline([{ role: "assistant", text: `  ${ABSTAIN_COPY.member.es}\n` }])).toBe(true);
    expect(followsDecline([{ role: "assistant", text: REPEAT_ABSTAIN_COPY.topics.en }])).toBe(true);
    expect(followsDecline([{ role: "assistant", text: ABSTAIN_COPY.member.en }, { role: "user", text: "hi" }])).toBe(false);
    expect(followsDecline([{ role: "user", text: ABSTAIN_COPY.member.en }])).toBe(false);
    expect(followsDecline([{ role: "assistant", text: "Tier 2 covers generic drugs." }])).toBe(false);
    expect(followsDecline(undefined)).toBe(false);
  });

  it("has a repeat line with topics and one without, in both languages", () => {
    expect(repeatAbstainMessage("en", true)).toBe("I still couldn't find that. Here are things I can help with, or talk to a person.");
    expect(repeatAbstainMessage("es", false)).toBe(REPEAT_ABSTAIN_COPY.noTopics.es);
  });
});

describe("buildExamples", () => {
  const script = (id: string, language: "en" | "es", group: string): UnitWithId =>
    ({ ...piece(id, { title: "Appeal handoff", kb: "member_services", language, intentIds: ["ms_appeal"] }), variantGroupId: group, published: { ...piece(id, { title: "Appeal handoff" }).published!, body: { type: "script", usage: "closing", lines: [], approvedTextHash: "" } } }) as UnitWithId;

  it("lists taxonomy example questions with approved pieces, labelled by the question, never a handoff for members", () => {
    const ex = buildExamples({ intents: INTENTS, units: UNITS, language: "en", channel: "member", policy });
    expect(ex.length).toBeGreaterThan(0);
    expect(ex.length).toBeLessThanOrEqual(MAX_EXAMPLES);
    for (const e of ex) {
      expect(e.label).toBe(e.question);
      expect(INTENTS.some((i) => i.exampleQuestions.includes(e.question))).toBe(true);
    }
    expect(ex.map((e) => e.question)).not.toContain("My drug was denied, how do I fight it?");
  });

  it("gives advocates one required process example when its approved script is live in the language", () => {
    const appealPolicy = { ...policy, categoryMap: { ...policy.categoryMap, appeal: { ...policy.categoryMap.appeal, scriptUnitId: "u_appeal_script_en" } } };
    const units = [...UNITS, script("u_appeal_script_en", "en", "vg_appeal")];
    const ex = buildExamples({ intents: INTENTS, units, language: "en", channel: "advocate", policy: appealPolicy });
    expect(ex.at(-1)?.question).toBe("My drug was denied, how do I fight it?");
    expect(ex.filter((e) => e.question === "My drug was denied, how do I fight it?")).toHaveLength(1);
    expect(buildExamples({ intents: INTENTS, units: UNITS, language: "en", channel: "advocate", policy: appealPolicy }).map((e) => e.question)).not.toContain(
      "My drug was denied, how do I fight it?",
    );
  });

  it("is the same list every time for the same content", () => {
    const a = buildExamples({ intents: INTENTS, units: UNITS, language: "es", channel: "member", policy });
    const b = buildExamples({ intents: INTENTS, units: [...UNITS].reverse(), language: "es", channel: "member", policy });
    expect(a).toEqual(b);
  });
});
