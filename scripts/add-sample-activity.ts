/**
 * Adds sample activity to the two committed seed states, so every Studio screen has something to look at in a
 * new workspace, without regenerating them (the same incremental approach as scripts/add-member-help-content.ts).
 * Each state is loaded into its own scratch workspace and everything below runs through the app's own functions
 * as the demo personas, with live Vertex AI:
 *
 *   - two short new documents (seed/sources/pharmacy-services.md and plan-letters.md) with hand written pieces
 *     in English and Spanish, checked, approved and published;
 *   - reviewed links between pieces of different documents (seed/links.json);
 *   - a piece that overlaps an existing one (left as a draft, so its document shows Needs your attention);
 *   - version history: pieces edited, approved and published again, and two whose newest version is approved
 *     and ready to publish while the earlier version keeps serving;
 *   - pieces in review at the peer, Legal and Clinical stages;
 *   - a newer version of plan-letters.md compared with its pieces (a document change with drafted updates, one
 *     submitted for review), and a newer version of member-services-help.md saved but not compared, so Preview
 *     changes and Compare and draft updates can be tried by hand;
 *   - a few declined questions asked on both channels, which the answer pipeline records as gaps with traces
 *     (kept only for those questions, and marked as sample traces).
 *
 * The run's phases are moved onto a plausible timeline (hours apart, after the existing content) and the seed's
 * generatedAt moves to just after the last phase, so the loader still shows everything as recent and in order.
 * Version 1 History events of the two existing pieces that gain versions are derived from their stored reviews
 * and publication record, since the seed holds no audit events from its generation.
 *
 * Every other document in seed/generated/*.json stays byte identical: the script compares the scratch workspace
 * with the seed, writes only new documents and an explicit list of changed ones, and refuses anything else.
 *
 * Run with the dev server's environment (STORE=memory AI=live GCP_PROJECT_ID=...):
 *   npx tsx --conditions=react-server scripts/add-sample-activity.ts [--dry]
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { getAi } from "../lib/ai/ai";
import { answer } from "../lib/answer/answer";
import { runChecks } from "../lib/checks";
import { unitText } from "../lib/checks/text";
import { workspacePath, ws } from "../lib/db/paths";
import { getStore } from "../lib/db/store";
import type { ArticleBody, AuditEvent, Edge, Gap, Intent, Review, ScriptBody, Section, Source, SourceVersion, Unit } from "../lib/domain/schemas";
import { applyDocumentChange } from "../lib/drift/apply";
import { contentHashOf, loadUnit, type Actor } from "../lib/governance/common";
import { decide, requiredStages, type Stage } from "../lib/governance/reviews";
import { editUnit, publishUnit, submitUnit } from "../lib/governance/workflow";
import { getGuard } from "../lib/guardrails/guard";
import { splitSections } from "../lib/pipeline/sections";
import { DEFAULT_CHANNELS } from "../lib/prompts/channel";
import { seedWorkspace, type SeedFile } from "../lib/workspace/seed";

const ROOT = process.cwd();
const SEED = path.join(ROOT, "seed");
const OUT = path.join(SEED, "generated");
const DRY = process.argv.includes("--dry");
const REVIEW_DAYS = 180;
const HOUR = 3_600_000;

const PRIYA: Actor = { personaId: "priya", role: "author" };
const MARCUS: Actor = { personaId: "marcus", role: "reviewer" };
const DANA: Actor = { personaId: "dana", role: "legal" };
const LENA: Actor = { personaId: "lena", role: "clinical" };
const APPROVER: Record<Stage, Actor> = { peer: MARCUS, legal: DANA, clinical: LENA };
const COMMENT: Record<Stage, string> = {
  peer: "Accurate and clear. Approved.",
  legal: "Wording matches the approved text. Approved with attestation.",
  clinical: "Clinically accurate. Approved.",
};

const PHARMACY = "pharmacy-services";
const LETTERS = "plan-letters";
const HELP = "member-services-help";
const NEW_INTENTS = ["rx_transfer", "rx_travel_refill", "rx_medicine_disposal", "ms_plan_letters"];

type Content = { title: string; summary: string; body: ArticleBody };
const article = (sections: [string, string][]): ArticleBody => ({ type: "article", sections: sections.map(([heading, text]) => ({ heading, text })) });

/** A new piece: its source section (the English title is the section heading unless `section` names it). */
type NewPiece = {
  id: string;
  source: string;
  section: string;
  kb: Unit["kb"];
  intentId: string;
  regulatedClass: Unit["regulatedClass"];
  en: Content;
  es?: Content;
};

// General information only: no member's own case, no phone numbers, no clinical advice beyond the source.
const TRANSFER: NewPiece = {
  id: `u_${PHARMACY}_v1_0`,
  source: PHARMACY,
  section: "Transferring a prescription to a network pharmacy",
  kb: "pharmacy",
  intentId: "rx_transfer",
  regulatedClass: "none",
  en: {
    title: "Transferring a prescription to a network pharmacy",
    summary: "How to move a prescription with refills left to another pharmacy in your plan's network.",
    body: article([
      [
        "How to transfer",
        "You can move a prescription that has refills left to another pharmacy in your plan's network. Ask the new pharmacy to transfer it for you, and give them the name and phone number of your current pharmacy and the Rx number printed on your prescription label. The new pharmacy contacts your current pharmacy and moves the prescription for you.",
      ],
      ["How long it takes", "A transfer is usually finished within one business day. Before you go to pick up your medicine, call the new pharmacy to check that it is ready."],
    ]),
  },
  es: {
    title: "Cómo transferir una receta a una farmacia de la red",
    summary: "Cómo pasar una receta que todavía tiene resurtidos a otra farmacia de la red de su plan.",
    body: article([
      [
        "Cómo transferirla",
        "Puede pasar una receta que todavía tiene resurtidos a otra farmacia de la red de su plan. Pida a la farmacia nueva que la transfiera por usted y dele el nombre y el número de teléfono de su farmacia actual y el número de receta impreso en la etiqueta. La farmacia nueva se comunica con su farmacia actual y transfiere la receta por usted.",
      ],
      ["Cuánto tarda", "Una transferencia suele quedar lista en un día hábil. Antes de ir a recoger su medicamento, llame a la farmacia nueva para confirmar que esté listo."],
    ]),
  },
};

const TRIP: NewPiece = {
  id: `u_${PHARMACY}_v1_1`,
  source: PHARMACY,
  section: "Refills before a trip",
  kb: "pharmacy",
  intentId: "rx_travel_refill",
  regulatedClass: "none",
  en: {
    title: "Getting a refill before a trip",
    summary: "How to ask for a refill early when you will be away from home when it is due.",
    body: article([
      [
        "How to ask",
        "If you will be away from home when your next refill is due, you can ask for it before you leave. Call your pharmacy at least five days before your trip and tell them the dates you will be away. The pharmacy then asks the plan to allow the refill early.",
      ],
      ["Good to know", "The plan allows an early refill for travel up to two times a year. Pack enough medicine for your whole trip, and keep it in your carry on bag when you fly."],
    ]),
  },
  es: {
    title: "Cómo resurtir una receta antes de un viaje",
    summary: "Cómo pedir un resurtido antes de tiempo cuando estará fuera de casa en la fecha en que le toca.",
    body: article([
      [
        "Cómo pedirlo",
        "Si va a estar fuera de casa cuando le toque su próximo resurtido, puede pedirlo antes de salir. Llame a su farmacia al menos cinco días antes del viaje y dígale las fechas en que estará fuera. Después, la farmacia le pide al plan que permita el resurtido antes de tiempo.",
      ],
      ["Para tener en cuenta", "El plan permite un resurtido anticipado por viaje hasta dos veces al año. Lleve suficiente medicamento para todo el viaje y guárdelo en su equipaje de mano si viaja en avión."],
    ]),
  },
};

/** Overlaps "Why a refill may not go through" (refill procedure): left as a draft for a person to merge. */
const REFUSED: NewPiece = {
  id: `u_${PHARMACY}_v1_2`,
  source: PHARMACY,
  section: "When a refill is refused",
  kb: "pharmacy",
  intentId: "rx_refill",
  regulatedClass: "none",
  en: {
    title: "When a refill is refused",
    summary: "Usual reasons a refill is refused or delayed, and what a member can do next.",
    body: article([
      [
        "Usual reasons",
        "A refill can be refused or delayed for a few usual reasons. It may be too early to refill, because the plan pays for a new fill only after most of the last supply is used. The drug may need prior authorization, which means your prescriber must send information to the plan before the plan can cover it. The prescription may have expired or have no refills left. The plan may also limit how much of some drugs it covers at one time.",
      ],
      [
        "What to do next",
        "If it is too early, ask for the first date the refill can be filled. If prior authorization is needed, ask your prescriber to send the request to the plan. If the prescription has expired or has no refills left, ask your prescriber for a new prescription. To learn why a refill of your own was refused, sign in or call Member Services.",
      ],
    ]),
  },
};

/** Clinical review: waits for Lena after the peer approval. */
const DISPOSAL: NewPiece = {
  id: `u_${PHARMACY}_v1_3`,
  source: PHARMACY,
  section: "Disposing of unused medicines",
  kb: "pharmacy",
  intentId: "rx_medicine_disposal",
  regulatedClass: "clinical",
  en: {
    title: "Disposing of unused medicines",
    summary: "Safe ways to get rid of medicines you no longer take or that have expired.",
    body: article([
      [
        "Where to take them",
        "Do not keep medicines you no longer take or that are past their expiration date. Many network pharmacies have a drop off box for unused medicines, and some communities hold take back days.",
      ],
      [
        "If there is no drop off box",
        "Mix the medicine with used coffee grounds or cat litter, seal it in a plastic bag and put it in your household trash. Do not flush medicines down the toilet unless the label says to. Before you throw away an empty bottle, remove or cover the label. If you are not sure how to dispose of a medicine, ask your pharmacist.",
      ],
    ]),
  },
};

const LETTERS_ARTICLE: NewPiece = {
  id: `u_${LETTERS}_v1_0`,
  source: LETTERS,
  section: "Letters and notices from your plan",
  kb: "member_services",
  intentId: "ms_plan_letters",
  regulatedClass: "none",
  en: {
    title: "Letters and notices from your plan",
    summary: "The letters your plan sends during the year and what each one means.",
    body: article([
      [
        "Explanation of Benefits",
        "An Explanation of Benefits is mailed in each month you fill a prescription. It lists the drugs you filled, what the plan paid and what you paid. It is not a bill. Keep it with your plan documents.",
      ],
      ["Annual Notice of Change", "Your Annual Notice of Change arrives by the end of September. It explains what will change in your plan next year, such as your costs or the list of covered drugs."],
      [
        "Coverage decision letter",
        "A coverage decision letter tells you whether the plan will cover a drug or a request. If you disagree with a coverage decision, you can ask for an appeal. Call Member Services and a person will help you with your appeal.",
      ],
    ]),
  },
  es: {
    title: "Cartas y avisos de su plan",
    summary: "Las cartas que su plan le envía durante el año y lo que significa cada una.",
    body: article([
      [
        "Explicación de Beneficios",
        "La Explicación de Beneficios se envía por correo en cada mes en que surte una receta. Muestra los medicamentos que surtió, lo que pagó el plan y lo que pagó usted. No es una factura. Guárdela con los documentos de su plan.",
      ],
      ["Aviso Anual de Cambios", "Su Aviso Anual de Cambios llega a más tardar a fines de septiembre. Explica qué cambiará en su plan el próximo año, como sus costos o la lista de medicamentos cubiertos."],
      [
        "Carta de decisión de cobertura",
        "Una carta de decisión de cobertura le dice si el plan cubrirá un medicamento o una solicitud. Si no está de acuerdo con una decisión de cobertura, puede pedir una apelación. Para recibir ayuda con su apelación, llame a Servicios para Miembros y una persona le atenderá.",
      ],
    ]),
  },
};

const NEW_PIECES = [TRANSFER, TRIP, REFUSED, DISPOSAL, LETTERS_ARTICLE];

type NewSource = { id: string; title: string; kb: Unit["kb"]; reference: string; system: string; docType: string };
const NEW_SOURCES: NewSource[] = [
  { id: PHARMACY, title: "Pharmacy services guide", kb: "pharmacy", reference: "RX SVC 011", system: "Pharmacy operations library", docType: "Help articles" },
  { id: LETTERS, title: "Plan letters and notices", kb: "member_services", reference: "MS LTR 006", system: "Member services knowledge library", docType: "Help articles" },
];

/** An author's edit of one piece in both languages (`es` omitted for a piece edited in English only). */
type Patch = { title?: string; summary?: string; body?: Unit["body"] };
type Edit = { id: string; changeSummary: string; en: (c: Content | ScriptBody) => Patch; es?: (c: Content | ScriptBody) => Patch };

const replaceSection = (heading: string, text: string) => (c: Content | ScriptBody) => {
  const body = (c as Content).body;
  if (!body.sections.some((s) => s.heading === heading)) throw new Error(`No section ${heading}`);
  return { body: { ...body, sections: body.sections.map((s) => (s.heading === heading ? { ...s, text } : s)) } };
};
const replaceLine = (n: number, text: string) => (c: Content | ScriptBody) => {
  const body = c as ScriptBody;
  if (!body.lines[n]) throw new Error(`No line ${n}`);
  return { body: { ...body, lines: body.lines.map((l, i) => (i === n ? { ...l, text } : l)) } };
};

const TRANSFER_V2: Edit = {
  id: TRANSFER.id,
  changeSummary: "Reworded the steps so the member knows what to have ready before calling.",
  en: replaceSection(
    "How to transfer",
    "You can move a prescription that has refills left to another pharmacy in your plan's network. Before you call, have ready the name and phone number of your current pharmacy and the Rx number printed on your prescription label. Then ask the new pharmacy to transfer the prescription. The new pharmacy contacts your current pharmacy and moves it for you.",
  ),
  es: replaceSection(
    "Cómo transferirla",
    "Puede pasar una receta que todavía tiene resurtidos a otra farmacia de la red de su plan. Antes de llamar, tenga a mano el nombre y el número de teléfono de su farmacia actual y el número de receta impreso en la etiqueta. Después, pida a la farmacia nueva que transfiera la receta. La farmacia nueva se comunica con su farmacia actual y la transfiere por usted.",
  ),
};

const PLAN_DOCS = "u_member-services-help_v1_3";
const PLAN_DOCS_V2: Edit = {
  id: PLAN_DOCS,
  changeSummary: "Added that printed copies are also available in large print.",
  en: replaceSection(
    "Asking for a printed copy",
    "If you would like a printed copy mailed to you, call Member Services and ask for the document by name. You can also ask for a copy in Spanish or in large print.",
  ),
  es: replaceSection(
    "Cómo pedir una copia impresa",
    "Si desea que le envíen una copia impresa por correo, llame a Servicios para Miembros y pida el documento por su nombre. También puede pedir una copia en español o en letra grande.",
  ),
};
const PLAN_DOCS_V3: Edit = {
  id: PLAN_DOCS,
  changeSummary: "Reworded where to find the documents in the online member account.",
  en: replaceSection(
    "Where to find them",
    "Your plan documents explain your benefits and how your plan works. They include a summary of your benefits, the list of covered drugs and the pharmacy directory. To view or download them, sign in to your online member account and open your plan documents.",
  ),
  es: replaceSection(
    "Dónde encontrarlos",
    "Los documentos de su plan explican sus beneficios y cómo funciona su plan. Incluyen un resumen de sus beneficios, la lista de medicamentos cubiertos y el directorio de farmacias. Para verlos o descargarlos, inicie sesión en su cuenta de miembro en línea y abra los documentos de su plan.",
  ),
};

const TRIP_V2: Edit = {
  id: TRIP.id,
  changeSummary: "Reworded the first step and added what to tell the pharmacy.",
  en: replaceSection(
    "How to ask",
    "If you will be away from home when your next refill is due, you can ask for it before you leave. Call your pharmacy at least five days before your trip. Tell them the dates you will be away and that the refill is for travel, so they can ask the plan to allow it early.",
  ),
  es: replaceSection(
    "Cómo pedirlo",
    "Si va a estar fuera de casa cuando le toque su próximo resurtido, puede pedirlo antes de salir. Llame a su farmacia al menos cinco días antes del viaje. Dígale las fechas en que estará fuera y que el resurtido es por un viaje, para que pueda pedirle al plan que lo permita antes de tiempo.",
  ),
};

const CONTACT = "u_contact_member_services";
const CONTACT_V2: Edit = {
  id: CONTACT,
  changeSummary: "Reworded the last line.",
  en: replaceLine(2, "Have your member ID card ready when you call, so the team can find your account quickly."),
  es: replaceLine(2, "Tenga lista su tarjeta de miembro cuando llame, para que el equipo pueda encontrar su cuenta rápidamente."),
};

const OPENING = "u_call-scripts_v1_0";
const OPENING_V2: Edit = {
  id: OPENING,
  changeSummary: "Reworded the greeting to sound warmer.",
  en: replaceLine(0, "Thank you for calling the pharmacy help line. I'm glad to help you today. May I have your member ID, please?"),
};

/**
 * Declined questions for the gaps queue, none of them a handoff or an urgent safety question. Asked in this
 * order, each on its channel; the pipeline groups close wordings into one gap. All are pharmacy questions, so the
 * gaps screen's filtered empty state still shows for Member services.
 */
const GAP_QUESTIONS: { question: string; channel: "member" | "advocate"; persona: string }[] = [
  { question: "Can my prescriptions be mailed to my home?", channel: "member", persona: "alex" },
  { question: "Can I get a flu shot at my pharmacy?", channel: "member", persona: "alex" },
  { question: "Can my pharmacy print my labels in large print?", channel: "member", persona: "alex" },
  { question: "Can I get my prescriptions mailed to my house?", channel: "advocate", persona: "sam" },
  { question: "Can I get the flu shot at my pharmacy?", channel: "advocate", persona: "sam" },
];

type Link = { from: string; to: string; type: Edge["type"]; reason: string };

const round = (v: number[]) => v.map((x) => Math.round(x * 1e6) / 1e6);
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const DASH = /[-–—]/;

/** Applies `f` to every ISO timestamp in a value. */
function mapTimes<T>(value: T, f: (ms: number) => number): T {
  if (typeof value === "string") return (ISO.test(value) ? new Date(f(Date.parse(value))).toISOString() : value) as T;
  if (Array.isArray(value)) return (typeof value[0] === "number" ? value : value.map((v) => mapTimes(v, f))) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapTimes(v, f)])) as T;
  return value;
}

/** Rounds stored embeddings the way the seed generator does. */
function roundEmbeddings(rel: string, doc: Record<string, unknown>): Record<string, unknown> {
  if (/^units\/[^/]+$/.test(rel)) {
    const u = doc as unknown as Unit;
    return {
      ...doc,
      draftEmbedding: u.draftEmbedding ? round(u.draftEmbedding) : null,
      published: u.published ? { ...u.published, embedding: round(u.published.embedding) } : null,
    };
  }
  if (/^gaps\/[^/]+$/.test(rel) && Array.isArray(doc.embedding)) return { ...doc, embedding: round(doc.embedding as number[]) };
  return doc;
}

async function readText(file: string): Promise<{ bytes: Buffer; text: string }> {
  const bytes = await fs.readFile(path.join(SEED, "sources", file));
  return { bytes, text: bytes.toString("utf8") };
}

/** The run's phases, as real start times, and where each lands on the seed's timeline (hours after generation). */
const PHASES = [
  { name: "new documents published", hours: 0.5 },
  { name: "first edits and new drafts", hours: 5 },
  { name: "second edits and reviews", hours: 10 },
  { name: "document versions saved and compared", hours: 14 },
  ...GAP_QUESTIONS.map((_, i) => ({ name: `declined question ${i + 1}`, hours: 15.5 + i * 0.6 })),
] as const;
/** The new generatedAt: shortly after the last phase, so all content reads as recent on load. */
const END_HOURS = 18.5;

async function runState(state: "initial" | "published", seed: SeedFile, links: Link[]) {
  const store = getStore();
  const wsId = `sample${randomBytes(6).toString("hex")}`;
  process.env.PRESENTER_WORKSPACE_IDS = [process.env.PRESENTER_WORKSPACE_IDS, wsId].filter(Boolean).join(",");
  const p = ws(wsId);
  const root = workspacePath(wsId);
  const G = Date.parse(seed.meta.generatedAt);
  const marks: number[] = [];
  const phase = (i: number) => {
    marks[i] = Date.now();
    console.log(`\n[${state}] ${PHASES[i].name}`);
  };
  const touched = new Set<string>();
  const log = (s: string) => console.log(`  ${s}`);

  try {
    // Loaded with no time offset, so stored timestamps equal the seed's and unchanged documents compare equal.
    await seedWorkspace(wsId, state, store, new Date(G));
    const guard = getGuard();

    phase(0);
    const { intents } = JSON.parse(await fs.readFile(path.join(SEED, "taxonomy.json"), "utf8")) as { intents: (Intent & { id: string })[] };
    const newIntents = intents.filter((i) => NEW_INTENTS.includes(i.id));
    if (newIntents.length !== NEW_INTENTS.length) throw new Error("seed/taxonomy.json is missing a new intent.");
    for (const { id, ...intent } of newIntents) await store.set(p.intent(id), intent);
    const intentOf = (id: string) => intents.find((i) => i.id === id)!;

    // The new documents: human authored, and DLP must find nothing to mask.
    const sections = new Map<string, Section[]>();
    const at0 = new Date().toISOString();
    for (const s of NEW_SOURCES) {
      const { bytes, text } = await readText(`${s.id}.md`);
      if ((await guard.deidentify(text, wsId)).text !== text) throw new Error(`${s.id} contains information DLP would mask.`);
      const secs = splitSections(text);
      sections.set(s.id, secs);
      const source: Source = {
        title: s.title,
        kb: s.kb,
        ownerId: PRIYA.personaId,
        sourceOfRecord: { system: s.system, reference: s.reference },
        currentVersion: 1,
        status: "ready",
        diagnosis: { docType: s.docType, quality: "good", issues: [], language: "en" },
        createdAt: at0,
        updatedAt: at0,
      };
      const version: SourceVersion = {
        gcsUri: `seed://sources/${s.id}.md`,
        rawHash: createHash("sha256").update(bytes).digest("hex"),
        scrubbedText: text,
        phiFindings: [],
        sections: secs,
        ingestedAt: at0,
        ingestedBy: PRIYA.personaId,
      };
      await store.set(p.source(s.id), source);
      await store.set(p.sourceVersion(s.id, 1), version);
    }

    // Drafts with live embeddings. Review dates follow the seed's convention: the review period from generation.
    const reviewBy = new Date(G + REVIEW_DAYS * 86_400_000).toISOString();
    const drafts: { id: string; unit: Omit<Unit, "draftEmbedding">; text: string }[] = [];
    for (const piece of NEW_PIECES) {
      const section = sections.get(piece.source)!.find((s) => s.heading === piece.section);
      if (!section) throw new Error(`No source section ${piece.section}.`);
      const intent = intentOf(piece.intentId);
      for (const lang of ["en", "es"] as const) {
        const c = piece[lang];
        if (!c) continue;
        const id = `${piece.id}_${lang}`;
        drafts.push({
          id,
          text: unitText(c),
          unit: {
            type: "article",
            kb: piece.kb,
            language: lang,
            variantGroupId: `vg_${piece.id}`,
            ...c,
            regulatedClass: piece.regulatedClass,
            intentIds: [piece.intentId],
            domain: intent.domain,
            topic: intent.topic,
            subtopic: intent.subtopic,
            ownerId: PRIYA.personaId,
            version: 1,
            status: "draft",
            contentHash: contentHashOf(c),
            published: null,
            retrievable: false,
            servingState: null,
            sourceRefs: [{ sourceId: piece.source, sourceVersion: 1, sectionId: section.id, sectionHash: section.hash }],
            reviewBy,
            expiresAt: null,
            canonicalOf: null,
            translationOf: lang === "es" ? `${piece.id}_en` : null,
            embeddingModel: process.env.EMBED_MODEL || "gemini-embedding-001",
            origin: "human_authored",
            aiRationale: "Written by the document owner as general information for members.",
            aiConfidence: 1,
            createdAt: at0,
            updatedAt: at0,
          },
        });
      }
    }
    const later = new Set([REFUSED.id, DISPOSAL.id].flatMap((id) => [`${id}_en`, `${id}_es`]));
    const now = drafts.filter((d) => !later.has(d.id));
    const vectors = await getAi().embed(now.map((d) => d.text), wsId);
    for (const [i, d] of now.entries()) await store.set(p.unit(d.id), { ...d.unit, draftEmbedding: vectors[i] } satisfies Unit);

    /** Checks, submit, every required approval and publish, as the matching personas. */
    const govern = async (id: string, opts: { stopAfter?: Stage | "approved" } = {}) => {
      touched.add(id);
      const unit = await loadUnit(wsId, id);
      const run = await runChecks(wsId, unit);
      const fails = run.results.filter((r) => r.status === "fail");
      if (fails.length) throw new Error(`${id} fails checks: ${fails.map((f) => `${f.check}: ${f.detail}`).join(" | ")}`);
      await submitUnit(wsId, id, PRIYA);
      const stages = requiredStages(unit);
      for (const stage of stages) {
        await decide(wsId, id, APPROVER[stage], { decision: "approved", comment: COMMENT[stage], ...(stage === "legal" ? { attestation: true } : {}) });
        if (opts.stopAfter === stage) {
          log(`${id} v${unit.version}: approved at ${stages.slice(0, stages.indexOf(stage) + 1).join(", ")}, waiting for ${stages[stages.indexOf(stage) + 1]}`);
          return;
        }
      }
      if (opts.stopAfter === "approved") {
        log(`${id} v${unit.version}: approved, ready to publish`);
        return;
      }
      await publishUnit(wsId, id, APPROVER[stages[stages.length - 1]]);
      log(`${id} v${unit.version}: published by ${APPROVER[stages[stages.length - 1]].personaId}`);
    };
    const order = (ids: string[]) => [...ids.filter((id) => id.endsWith("_en")), ...ids.filter((id) => id.endsWith("_es"))];
    for (const id of order(now.map((d) => d.id))) await govern(id);

    // Reviewed links, stored for the English pieces and their Spanish variants where both exist.
    let linkCount = 0;
    for (const l of links) {
      for (const lang of ["en", "es"] as const) {
        const from = l.from.replace(/_en$/, `_${lang}`);
        const to = l.to.replace(/_en$/, `_${lang}`);
        const [a, b] = await Promise.all([store.get<Unit>(p.unit(from)), store.get<Unit>(p.unit(to))]);
        if (!a || !b) {
          if (lang === "en" && (state === "published" || !l.from.startsWith("u_rx-pricing"))) throw new Error(`Link ${l.from} to ${l.to}: a piece is missing.`);
          continue;
        }
        if (a.status === "retired" || b.status === "retired") throw new Error(`Link ${from} to ${to}: a piece is retired.`);
        // Retrieval follows these links to add context (lib/retrieval/graph.ts), so they never cross knowledge bases.
        if ((l.type === "uses" || l.type === "explains") && a.kb !== b.kb) throw new Error(`Link ${from} to ${to} crosses knowledge bases.`);
        const edge: Edge = { from, to, type: l.type, createdBy: "system:seed" };
        await store.set(p.edge(`e_link_${l.type}_${from}_${to}`), edge);
        linkCount++;
      }
    }
    log(`${linkCount} links stored`);

    // Version 1 History of the existing pieces that gain versions, from their stored reviews and publication.
    for (const base of [PLAN_DOCS, CONTACT]) {
      for (const lang of ["en", "es"] as const) {
        const id = `${base}_${lang}`;
        const unit = await loadUnit(wsId, id);
        if (!unit.published || unit.version !== 1) throw new Error(`${id} is not a published version 1.`);
        const stages = requiredStages(unit);
        const reviews = await Promise.all(stages.map((s) => store.get<Review>(p.review(`${id}__v1__${s}`))));
        const event = (e: Omit<AuditEvent, "targetType" | "targetId">) => store.set(p.auditEvent(randomUUID()), { ...e, targetType: "unit", targetId: id });
        const first = reviews[0];
        if (!first?.requestedBy || reviews.some((r) => !r?.decidedAt || !r.decidedBy)) throw new Error(`${id} has no decided reviews.`);
        await event({ actorId: first.requestedBy, actorRole: "author", action: "unit_submitted", at: unit.createdAt, before: { status: "draft" }, after: { status: "in_review", version: 1 } });
        for (const [i, r] of reviews.entries()) {
          const last = i === reviews.length - 1;
          await event({
            actorId: r!.decidedBy!,
            actorRole: APPROVER[r!.stage].role,
            action: "review_approved",
            at: r!.decidedAt!,
            before: { status: "in_review" },
            after: { status: last ? "approved" : "in_review", stage: r!.stage, version: 1, comment: r!.comment },
          });
        }
        const by = unit.published.publishedBy;
        await event({
          actorId: by,
          actorRole: by === "dana" ? "legal" : by === "lena" ? "clinical" : "reviewer",
          action: "unit_published",
          at: unit.published.publishedAt,
          before: { publishedVersion: null, servingState: null },
          after: { publishedVersion: 1, servingState: "live" },
        });
      }
    }

    /** Applies an edit as Priya in English, then Spanish. */
    const edit = async (e: Edit): Promise<string[]> => {
      const ids: string[] = [];
      for (const lang of ["en", "es"] as const) {
        const fn = e[lang];
        if (!fn) continue;
        const id = `${e.id}_${lang}`;
        const unit = await loadUnit(wsId, id);
        const patch = fn(unit.body.type === "script" ? unit.body : { title: unit.title, summary: unit.summary, body: unit.body as ArticleBody });
        await editUnit(wsId, id, PRIYA, { ...patch, changeSummary: e.changeSummary } as Parameters<typeof editUnit>[3]);
        touched.add(id);
        ids.push(id);
      }
      return ids;
    };

    phase(1);
    for (const id of order(await edit(TRANSFER_V2))) await govern(id);
    for (const id of order(await edit(PLAN_DOCS_V2))) await govern(id);
    // The overlapping piece and the clinical article arrive as drafts.
    const fresh = drafts.filter((d) => later.has(d.id));
    const vectors2 = await getAi().embed(fresh.map((d) => d.text), wsId);
    const stamp = new Date().toISOString();
    for (const [i, d] of fresh.entries()) {
      await store.set(p.unit(d.id), { ...d.unit, createdAt: stamp, updatedAt: stamp, draftEmbedding: vectors2[i] } satisfies Unit);
      touched.add(d.id);
    }
    const dup = await runChecks(wsId, await loadUnit(wsId, `${REFUSED.id}_en`));
    const dupResult = dup.results.find((r) => r.check === "duplicates")!;
    if (dupResult.status === "pass") throw new Error(`${REFUSED.id}_en was not flagged as a duplicate: ${dupResult.detail}`);
    const dupOther = (JSON.parse(dupResult.evidence) as { otherUnitId: string }).otherUnitId;
    if (dupOther !== "u_refill-procedure_v1_1_en") throw new Error(`${REFUSED.id}_en matched ${dupOther}, not the refill article.`);
    log(`${REFUSED.id}_en: duplicates ${dupResult.status}, ${dupResult.detail}`);
    const disposal = await runChecks(wsId, await loadUnit(wsId, `${DISPOSAL.id}_en`));
    const disposalFails = disposal.results.filter((r) => r.status === "fail");
    if (disposalFails.length) throw new Error(`${DISPOSAL.id}_en fails checks: ${disposalFails.map((f) => f.detail).join(" | ")}`);
    await submitUnit(wsId, `${DISPOSAL.id}_en`, PRIYA);
    log(`${DISPOSAL.id}_en: submitted for review`);

    phase(2);
    for (const id of order(await edit(PLAN_DOCS_V3))) await govern(id);
    await decide(wsId, `${DISPOSAL.id}_en`, MARCUS, { decision: "approved", comment: COMMENT.peer });
    log(`${DISPOSAL.id}_en: peer approved, waiting for clinical`);
    for (const id of order(await edit(TRIP_V2))) await govern(id, { stopAfter: "approved" });
    for (const id of order(await edit(CONTACT_V2))) await govern(id, { stopAfter: "approved" });
    for (const id of await edit(OPENING_V2)) await govern(id, { stopAfter: "peer" });

    phase(3);
    // A newer version of the help topics, saved and not compared: Preview changes works on it by hand.
    const help = await readText(`${HELP}-v2.md`);
    const helpV1 = (await store.get<SourceVersion>(p.sourceVersion(HELP, 1)))!;
    const original = await readText(`${HELP}.md`);
    if (helpV1.scrubbedText !== original.text) throw new Error(`${HELP} version 1 differs from seed/sources/${HELP}.md.`);
    for (const [id, file, text, bytes] of [
      [HELP, `${HELP}-v2.md`, help.text, help.bytes],
      [LETTERS, `${LETTERS}-v2.md`, (await readText(`${LETTERS}-v2.md`)).text, (await readText(`${LETTERS}-v2.md`)).bytes],
    ] as const) {
      if ((await guard.deidentify(text, wsId)).text !== text) throw new Error(`${file} contains information DLP would mask.`);
      const at = new Date().toISOString();
      const version: SourceVersion = {
        gcsUri: `seed://sources/${file}`,
        rawHash: createHash("sha256").update(bytes).digest("hex"),
        scrubbedText: text,
        phiFindings: [],
        sections: splitSections(text),
        ingestedAt: at,
        ingestedBy: PRIYA.personaId,
      };
      await store.set(p.sourceVersion(id, 2), version);
      await store.update(p.source(id), { currentVersion: 2, updatedAt: at });
    }
    // The letters change is compared, and Priya submits the English drafted update; the Spanish one waits for her.
    const { alert } = await applyDocumentChange(wsId, PRIYA, LETTERS);
    log(`document change ${alert.id}: ${alert.outcomes.map((o) => `${o.unitId} ${o.kind}${o.proposedVersion ? ` v${o.proposedVersion}` : ""}`).join(", ")}`);
    for (const o of alert.outcomes) touched.add(o.unitId);
    const proposals = alert.outcomes.filter((o) => o.proposedVersion);
    if (proposals.length !== 2) throw new Error(`Expected two drafted updates, got ${proposals.length}.`);
    for (const o of proposals) {
      const u = await loadUnit(wsId, o.unitId);
      const shown = [u.title, u.summary, ...(u.body.type === "article" ? u.body.sections.flatMap((s) => [s.heading, s.text]) : [])];
      const dashed = shown.filter((s) => DASH.test(s));
      if (dashed.length) throw new Error(`The drafted update of ${o.unitId} has a dash: ${dashed.join(" | ")}. Run again.`);
    }
    await submitUnit(wsId, `${LETTERS_ARTICLE.id}_en`, PRIYA);
    log(`${LETTERS_ARTICLE.id}_en: drafted update submitted for review`);

    // Declined questions, recorded as gaps by the answer pipeline.
    for (const [i, q] of GAP_QUESTIONS.entries()) {
      phase(4 + i);
      const before = await store.list<Gap>(p.gaps());
      let gap: (Gap & { id: string }) | undefined;
      // A model outage ends in a safe response that is not a gap; such an attempt is asked again (its trace is left out).
      for (let attempt = 1; attempt <= 3 && !gap; attempt++) {
        const r = await answer({ question: q.question, channel: q.channel }, { wsId, personaId: q.persona, channelConfig: DEFAULT_CHANNELS[q.channel], offerSuggestions: true });
        // The gap is written within the answer's bounded wait; give a slow write a moment.
        await new Promise((res) => setTimeout(res, 1500));
        gap = (await store.list<Gap>(p.gaps())).find((g) => g.traceIds.includes(r.traceId));
        log(`"${q.question}" (attempt ${attempt}): ${r.abstained ? `declined (${r.abstainReason}, ${r.risk?.tier ?? "no tier"})` : "answered"}${r.error ? `, error ${r.error}` : ""}, ${gap ? (before.some((b) => b.id === gap!.id) ? `joined gap ${gap.id}` : `new gap ${gap.id}`) : "no gap"}`);
      }
      if (!gap) throw new Error(`"${q.question}" was not recorded as a gap. Choose another question.`);
      if (gap.kb !== "pharmacy") throw new Error(`"${q.question}" was recorded for ${gap.kb}, not pharmacy.`);
    }
    marks.push(Date.now());

    // Collect everything the run changed, compared with the seed.
    const docs = (store as unknown as { docs: Map<string, unknown> }).docs;
    const gaps = await store.list<Gap>(p.gaps());
    const gapTraces = new Set(gaps.flatMap((g) => g.traceIds));
    const changedAllowed = new Set([
      ...[PLAN_DOCS, CONTACT].flatMap((b) => [`units/${b}_en`, `units/${b}_es`]),
      `units/${OPENING}_en`,
      `sources/${HELP}`,
    ]);
    const added: Record<string, unknown> = {};
    const changed: Record<string, unknown> = {};
    const skipped = new Map<string, number>();
    const skip = (k: string) => skipped.set(k, (skipped.get(k) ?? 0) + 1);
    for (const [full, raw] of docs) {
      if (!full.startsWith(`${root}/`)) continue;
      const rel = full.slice(root.length + 1);
      const col = rel.split("/")[0];
      const doc = roundEmbeddings(rel, raw as Record<string, unknown>);
      if (rel in seed.docs) {
        if (JSON.stringify(doc) === JSON.stringify(seed.docs[rel])) continue;
        if (!changedAllowed.has(rel)) throw new Error(`${state}: ${rel} changed unexpectedly.`);
        changed[rel] = doc;
        continue;
      }
      if (col === "meta" || col === "ingestJobs") {
        skip(col);
        continue;
      }
      if (col === "audit") {
        const e = doc as unknown as AuditEvent;
        const keep = (e.targetType === "unit" && touched.has(e.targetId)) || e.action === "drift_applied";
        if (!keep) {
          skip(`audit ${e.action}`);
          continue;
        }
      } else if (col === "traces") {
        if (!gapTraces.has(rel.split("/")[1])) {
          skip("traces");
          continue;
        }
        // Marked as sample, so they never count as answers given right now (lib/obs/responseTime.ts).
        added[rel] = { ...doc, sample: true };
        continue;
      } else if (!["sources", "units", "intents", "edges", "checks", "reviews", "drift", "gaps", "conflicts"].includes(col)) {
        throw new Error(`${state}: unexpected new document ${rel}.`);
      }
      added[rel] = doc;
    }
    for (const rel of changedAllowed) if (!(rel in changed)) throw new Error(`${state}: ${rel} was expected to change.`);

    // The timeline: each phase moves to its place after the existing content; other times stay as they are.
    const runStart = marks[0];
    const runEnd = marks[marks.length - 1];
    const targets = PHASES.map((ph) => G + ph.hours * HOUR);
    PHASES.forEach((_, i) => {
      const end = marks[i + 1];
      if (targets[i] + (end - marks[i]) >= (targets[i + 1] ?? G + END_HOURS * HOUR)) throw new Error(`Phase ${PHASES[i].name} took too long for its slot.`);
    });
    const f = (t: number) => {
      if (t < runStart || t > runEnd) return t;
      let i = marks.length - 2;
      while (i > 0 && t < marks[i]) i--;
      return targets[i] + (t - marks[i]);
    };
    const mapped = (v: unknown) => mapTimes(v, f);
    for (const k of Object.keys(added)) added[k] = mapped(added[k]);
    for (const k of Object.keys(changed)) changed[k] = mapped(changed[k]);

    const counts = new Map<string, number>();
    for (const k of Object.keys(added)) counts.set(k.split("/")[0] + (k.split("/").length > 2 ? `/${k.split("/")[2]}` : ""), (counts.get(k.split("/")[0] + (k.split("/").length > 2 ? `/${k.split("/")[2]}` : "")) ?? 0) + 1);
    log(`added ${Object.keys(added).length}: ${[...counts].map(([k, n]) => `${k} ${n}`).join(", ")}`);
    log(`changed ${Object.keys(changed).length}: ${Object.keys(changed).join(", ")}`);
    log(`left out: ${[...skipped].map(([k, n]) => `${k} ${n}`).join(", ")}`);
    return { added, changed, generatedAt: new Date(G + END_HOURS * HOUR).toISOString() };
  } finally {
    await store.deleteCollectionTree(root);
  }
}

async function main(): Promise<void> {
  if (process.env.AI !== "live" || process.env.STORE !== "memory") throw new Error("Run with AI=live STORE=memory.");
  const links = (JSON.parse(await fs.readFile(path.join(SEED, "links.json"), "utf8")) as { links: Link[] }).links;
  for (const l of links) if (DASH.test(l.reason)) throw new Error(`Link reason has a dash: ${l.reason}`);
  const files = await Promise.all(
    (["published", "initial"] as const).map(async (state) => {
      const file = path.join(OUT, `${state}.json`);
      return { state, file, seed: JSON.parse(await fs.readFile(file, "utf8")) as SeedFile };
    }),
  );
  for (const f of files) if (f.seed.docs[`sources/${PHARMACY}`]) throw new Error(`${f.state}: the sample activity is already in the seed.`);

  const results = [];
  for (const f of files) results.push({ ...f, result: await runState(f.state, f.seed, links) });

  for (const { state, file, seed, result } of results) {
    const docs = { ...seed.docs };
    for (const [k, v] of Object.entries(result.added)) {
      if (k in docs) throw new Error(`${state}: ${k} already exists.`);
      docs[k] = v;
    }
    for (const [k, v] of Object.entries(result.changed)) docs[k] = v;
    const units = Object.entries(docs).filter(([k]) => /^units\/[^/]+$/.test(k)).map(([, v]) => v as Unit);
    const next: SeedFile = {
      meta: {
        ...seed.meta,
        generatedAt: result.generatedAt,
        counts: {
          ...seed.meta.counts,
          documents: Object.keys(docs).length,
          sources: Object.keys(docs).filter((k) => /^sources\/[^/]+$/.test(k)).length,
          units: units.length,
          published: units.filter((u) => u.retrievable).length,
          retired: units.filter((u) => u.status === "retired").length,
        },
      },
      docs,
    };
    for (const [k, v] of Object.entries(seed.docs)) {
      if (!(k in result.changed) && JSON.stringify(next.docs[k]) !== JSON.stringify(v)) throw new Error(`${state}: ${k} would change.`);
    }
    console.log(`\n${state}.json: ${Object.keys(result.added).length} added, ${Object.keys(result.changed).length} changed, counts ${JSON.stringify(next.meta.counts)}`);
    if (!DRY) await fs.writeFile(file, `${JSON.stringify(next)}\n`, "utf8");
  }
  if (DRY) console.log("\nDry run: nothing written.");
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? (e.stack ?? e.message) : e);
  process.exit(1);
});
