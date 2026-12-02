/**
 * Adds everyday Member services content to the two committed seed states without regenerating them (the same
 * incremental approach as scripts/add-refill-article.ts). A full regeneration would re-extract every source
 * with live AI and change unrelated content, so this script changes only what the new content needs:
 *
 *   - six general help articles in English and Spanish, from a new source (seed/sources/member-services-help.md),
 *     each authored by the Author and approved and published by the Reviewer;
 *   - the Member Services contact script in English and Spanish, appended to the compliance script library
 *     (seed/scripts.json; the earlier sections of that source and their hashes are checked to be unchanged),
 *     approved by the Reviewer and then Legal with attestation, and published by Legal;
 *   - the new intents from seed/taxonomy.json, and the risk policy from seed/riskPolicy.json (the
 *     contact_request category), so riskPolicy/1 stays equal to the committed policy.
 *
 * Units are created through the real governance functions (checks, submit, approvals, publish) with live
 * embeddings. Every other document in seed/generated/*.json stays byte identical; the script prints the
 * documents it added or changed and refuses to write if anything else differs.
 *
 * Run with: GCP_PROJECT_ID=answer-engine-demo AI=live STORE=memory npx tsx --conditions=react-server scripts/add-member-help-content.ts
 */
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { getAi } from "../lib/ai/ai";
import { runChecks } from "../lib/checks";
import { unitText } from "../lib/checks/text";
import { workspacePath, ws } from "../lib/db/paths";
import { getStore } from "../lib/db/store";
import type { ArticleBody, CheckRun, Intent, ScriptBody, Section, Source, SourceVersion, Unit } from "../lib/domain/schemas";
import { contentHashOf, loadUnit, type Actor } from "../lib/governance/common";
import { decide, requiredStages, type Stage } from "../lib/governance/reviews";
import { publishUnit, submitUnit } from "../lib/governance/workflow";
import { getGuard } from "../lib/guardrails/guard";
import { splitSections } from "../lib/pipeline/sections";
import { seedWorkspace, type SeedFile } from "../lib/workspace/seed";

const ROOT = process.cwd();
const SEED = path.join(ROOT, "seed");
const OUT = path.join(SEED, "generated");
const REVIEW_DAYS = 180;
const PRIYA: Actor = { personaId: "priya", role: "author" };
const APPROVER: Record<Stage, Actor> = {
  peer: { personaId: "marcus", role: "reviewer" },
  legal: { personaId: "dana", role: "legal" },
  clinical: { personaId: "lena", role: "clinical" },
};
const COMMENT: Record<Stage, string> = {
  peer: "Accurate and clear. Approved.",
  legal: "Wording matches the approved text. Approved with attestation.",
  clinical: "Clinically accurate. Approved.",
};
const HELP_SOURCE = "member-services-help";
const SCRIPT_SOURCE = "risk-handling";
const CONTACT_ID = "u_contact_member_services";
const NEW_INTENTS = [
  "contact_member_services",
  "ms_id_card",
  "ms_find_pharmacy",
  "ms_update_contact",
  "ms_plan_documents",
  "ms_member_services_help",
  "ms_online_account",
];

type Lang = "en" | "es";
type Article = { intentId: string; en: { title: string; summary: string; body: ArticleBody }; es: { title: string; summary: string; body: ArticleBody } };
const article = (sections: [string, string][]): ArticleBody => ({ type: "article", sections: sections.map(([heading, text]) => ({ heading, text })) });

/**
 * The English articles say what the source says, section by section, under short headings. The source section
 * is the article's English title. Spanish versions are written for Spanish speaking members, not translated on
 * the fly. General information only: no member's own case, no clinical advice, no phone numbers.
 */
const ARTICLES: Article[] = [
  {
    intentId: "ms_id_card",
    en: {
      title: "Replacing a lost member ID card",
      summary: "How to get a new member ID card if yours is lost, stolen or damaged.",
      body: article([
        [
          "How to ask for a new card",
          "If your member ID card is lost, stolen or damaged, you can ask for a new one. Sign in to your online member account and choose to order a new ID card, or call Member Services using the number in your plan documents. The new card is mailed to the address we have on file, so check that your address is up to date first.",
        ],
        [
          "While you wait",
          "You can still fill prescriptions while you wait for your new card. You can view a digital copy of your card in your online member account. At the pharmacy, tell the pharmacist you are waiting for a new card, and they can often look up your coverage for you.",
        ],
      ]),
    },
    es: {
      title: "Cómo reemplazar una tarjeta de miembro perdida",
      summary: "Cómo obtener una tarjeta de miembro nueva si la suya se perdió, se la robaron o está dañada.",
      body: article([
        [
          "Cómo pedir una tarjeta nueva",
          "Si su tarjeta de miembro se perdió, se la robaron o está dañada, puede pedir una nueva. Inicie sesión en su cuenta de miembro en línea y elija pedir una tarjeta nueva, o llame a Servicios para Miembros al número que aparece en los documentos de su plan. La tarjeta nueva se envía por correo a la dirección que tenemos registrada, así que primero confirme que su dirección esté al día.",
        ],
        [
          "Mientras espera",
          "Puede seguir surtiendo sus recetas mientras espera su tarjeta nueva. Puede ver una copia digital de su tarjeta en su cuenta de miembro en línea. En la farmacia, dígale al farmacéutico que está esperando una tarjeta nueva; a menudo puede buscar su cobertura por usted.",
        ],
      ]),
    },
  },
  {
    intentId: "ms_find_pharmacy",
    en: {
      title: "Finding a network pharmacy",
      summary: "How to find a pharmacy in your plan's network near you.",
      body: article([
        [
          "Use the pharmacy finder",
          "A network pharmacy is a pharmacy that works with your plan. To find one, sign in to your online member account and open the pharmacy finder. Search by address or ZIP code to see network pharmacies near you, with their addresses and opening hours. Your plan documents also include a pharmacy directory.",
        ],
        [
          "Before you go",
          "Check that a pharmacy is in the network before you fill a prescription there, because your plan may not cover prescriptions filled at a pharmacy outside the network. If you are not sure, ask the pharmacy or call Member Services.",
        ],
      ]),
    },
    es: {
      title: "Cómo encontrar una farmacia de la red",
      summary: "Cómo encontrar una farmacia de la red de su plan cerca de usted.",
      body: article([
        [
          "Use el buscador de farmacias",
          "Una farmacia de la red es una farmacia que trabaja con su plan. Para encontrar una, inicie sesión en su cuenta de miembro en línea y abra el buscador de farmacias. Busque por dirección o código postal para ver las farmacias de la red cerca de usted, con su dirección y su horario. Los documentos de su plan también incluyen un directorio de farmacias.",
        ],
        [
          "Antes de ir",
          "Confirme que la farmacia sea de la red antes de surtir una receta allí, porque es posible que su plan no cubra las recetas surtidas en una farmacia fuera de la red. Si no está seguro, pregunte en la farmacia o llame a Servicios para Miembros.",
        ],
      ]),
    },
  },
  {
    intentId: "ms_update_contact",
    en: {
      title: "Updating your address or phone number",
      summary: "How to change the address or phone number your plan has on file.",
      body: article([
        [
          "How to update your details",
          "Keep your address and phone number up to date, so your ID card, plan documents and other mail reach you on time. To change them, sign in to your online member account and open your profile, or call Member Services. You can see the change in your profile once it is saved.",
        ],
        [
          "If you are moving",
          "If you are moving, update your address before you move so your mail follows you. Then use the pharmacy finder to look for network pharmacies near your new home.",
        ],
      ]),
    },
    es: {
      title: "Cómo actualizar su dirección o número de teléfono",
      summary: "Cómo cambiar la dirección o el número de teléfono que su plan tiene registrados.",
      body: article([
        [
          "Cómo actualizar sus datos",
          "Mantenga al día su dirección y su número de teléfono, para que su tarjeta de miembro, los documentos de su plan y el resto del correo le lleguen a tiempo. Para cambiarlos, inicie sesión en su cuenta de miembro en línea y abra su perfil, o llame a Servicios para Miembros. Puede ver el cambio en su perfil una vez que se guarde.",
        ],
        [
          "Si se va a mudar",
          "Si se va a mudar, actualice su dirección antes de la mudanza para que su correo le siga. Después, use el buscador de farmacias para buscar farmacias de la red cerca de su nuevo hogar.",
        ],
      ]),
    },
  },
  {
    intentId: "ms_plan_documents",
    en: {
      title: "Getting your plan documents",
      summary: "Where to find your plan documents, such as your benefits summary and the list of covered drugs.",
      body: article([
        [
          "Where to find them",
          "Your plan documents explain your benefits and how your plan works. They include a summary of your benefits, the list of covered drugs and the pharmacy directory. You can view and download them when you sign in to your online member account.",
        ],
        [
          "Asking for a printed copy",
          "If you would like a printed copy mailed to you, call Member Services and ask for the document by name. You can also ask for a copy in Spanish.",
        ],
      ]),
    },
    es: {
      title: "Cómo obtener los documentos de su plan",
      summary: "Dónde encontrar los documentos de su plan, como el resumen de beneficios y la lista de medicamentos cubiertos.",
      body: article([
        [
          "Dónde encontrarlos",
          "Los documentos de su plan explican sus beneficios y cómo funciona su plan. Incluyen un resumen de sus beneficios, la lista de medicamentos cubiertos y el directorio de farmacias. Puede verlos y descargarlos cuando inicia sesión en su cuenta de miembro en línea.",
        ],
        [
          "Cómo pedir una copia impresa",
          "Si desea que le envíen una copia impresa por correo, llame a Servicios para Miembros y pida el documento por su nombre. También puede pedir una copia en español.",
        ],
      ]),
    },
  },
  {
    intentId: "ms_member_services_help",
    en: {
      title: "What Member Services can help with",
      summary: "The kinds of questions our Member Services team answers, and what to have ready.",
      body: article([
        [
          "What the team can help with",
          "Our Member Services team answers questions about your benefits, your prescriptions, your ID card and your plan documents. They can also help you update your address or phone number, find a network pharmacy, and understand a bill or a letter from your plan.",
        ],
        [
          "Before you call",
          "Have your member ID card with you, and any bill or letter you have a question about. Many everyday questions are also answered in this chat and in your online member account.",
        ],
      ]),
    },
    es: {
      title: "Con qué le puede ayudar Servicios para Miembros",
      summary: "Los tipos de preguntas que responde nuestro equipo de Servicios para Miembros, y qué tener a mano.",
      body: article([
        [
          "En qué le puede ayudar el equipo",
          "Nuestro equipo responde preguntas sobre sus beneficios, sus recetas, su tarjeta de miembro y los documentos de su plan. También puede ayudarle a actualizar su dirección o número de teléfono, encontrar una farmacia de la red y entender una factura o una carta de su plan.",
        ],
        [
          "Antes de llamar",
          "Tenga a mano su tarjeta de miembro y cualquier factura o carta sobre la que tenga preguntas. Muchas preguntas de todos los días también se responden en este chat y en su cuenta de miembro en línea.",
        ],
      ]),
    },
  },
  {
    intentId: "ms_online_account",
    en: {
      title: "Setting up your online member account",
      summary: "How to create your online member account and what to do if you cannot sign in.",
      body: article([
        [
          "Create your account",
          "Your online member account lets you see your benefits, order a new ID card, update your contact details and find a network pharmacy. To create one, go to the member website, choose Create account and enter the details printed on your member ID card. You then choose a username and a password.",
        ],
        [
          "If you cannot sign in",
          "If you forget your password, choose Forgot password on the sign in page to set a new one. If you still cannot sign in, call Member Services and the team can help.",
        ],
      ]),
    },
    es: {
      title: "Cómo crear su cuenta de miembro en línea",
      summary: "Cómo crear su cuenta de miembro en línea y qué hacer si no puede iniciar sesión.",
      body: article([
        [
          "Cree su cuenta",
          "Con su cuenta de miembro en línea puede ver sus beneficios, pedir una tarjeta de miembro nueva, actualizar sus datos de contacto y encontrar una farmacia de la red. Para crearla, entre al sitio web para miembros, elija la opción para crear una cuenta e ingrese los datos impresos en su tarjeta de miembro. Después elija un nombre de usuario y una contraseña.",
        ],
        [
          "Si no puede iniciar sesión",
          "Si olvidó su contraseña, elija la opción para restablecerla en la página de inicio de sesión. Si aún no puede iniciar sesión, llame a Servicios para Miembros y el equipo le ayudará.",
        ],
      ]),
    },
  },
];

type ScriptSeed = {
  source: { id: string; title: string };
  units: { id: string; type: "script" | "task"; usage?: ScriptBody["usage"]; regulatedClass: Unit["regulatedClass"]; intentIds: string[]; en: ScriptContent; es: ScriptContent }[];
};
type ScriptContent = { title: string; summary: string; lines?: string[]; trigger?: string; inputs?: unknown[]; steps?: unknown[] };

/** The same body scripts/generate-seed.ts builds for a script library entry. */
function scriptBody(u: ScriptSeed["units"][number], c: ScriptContent): ScriptBody {
  return {
    type: "script",
    usage: u.usage ?? "closing",
    lines: (c.lines ?? []).map((text, i) => ({ id: `l${i + 1}`, text, verbatim: true, label: "Verbatim (Legal)" })),
    approvedTextHash: "",
  };
}

/** The script library source text exactly as scripts/generate-seed.ts writes it. */
function libraryText(seed: ScriptSeed): string {
  return [
    `# ${seed.source.title}`,
    ...seed.units.map((u) => {
      const c = u.en;
      const body =
        u.type === "script"
          ? scriptBody(u, c)
          : ({ type: "task", trigger: c.trigger ?? "", inputs: c.inputs ?? [], steps: c.steps ?? [] } as Unit["body"]);
      return `## ${c.title}\n\n${unitText({ title: c.title, summary: c.summary, body }).split("\n").slice(1).join("\n")}`;
    }),
  ].join("\n\n");
}

const round = (v: number[]) => v.map((x) => Math.round(x * 1e6) / 1e6);
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

/** Moves every ISO timestamp in a document by `ms`, so new documents read as made with the rest of the seed. */
function shiftTimes<T>(value: T, ms: number): T {
  if (typeof value === "string") return (ISO.test(value) ? new Date(Date.parse(value) + ms).toISOString() : value) as T;
  if (Array.isArray(value)) return value.map((v) => shiftTimes(v, ms)) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shiftTimes(v, ms)])) as T;
  return value;
}

async function readJson<T>(file: string): Promise<T> {
  return JSON.parse(await fs.readFile(path.join(SEED, file), "utf8")) as T;
}

async function main(): Promise<void> {
  if (process.env.AI !== "live" || process.env.STORE !== "memory") throw new Error("Run with AI=live STORE=memory.");
  const store = getStore();
  const wsId = `msghelp${randomBytes(6).toString("hex")}`;
  process.env.PRESENTER_WORKSPACE_IDS = [process.env.PRESENTER_WORKSPACE_IDS, wsId].filter(Boolean).join(",");
  const p = ws(wsId);
  const files = await Promise.all(
    (["initial", "published"] as const).map(async (state) => {
      const file = path.join(OUT, `${state}.json`);
      const raw = await fs.readFile(file, "utf8");
      return { state, file, raw, seed: JSON.parse(raw) as SeedFile };
    }),
  );
  if (files[1].seed.docs[`units/${CONTACT_ID}_en`]) throw new Error("The member services content is already in the seed.");

  try {
    await seedWorkspace(wsId, "published", store);
    const guard = getGuard();

    // Configuration: the new intents and the committed risk policy (with the contact_request category).
    const { intents } = await readJson<{ intents: (Intent & { id: string })[] }>("taxonomy.json");
    const newIntents = intents.filter((i) => NEW_INTENTS.includes(i.id));
    if (newIntents.length !== NEW_INTENTS.length) throw new Error("seed/taxonomy.json is missing a new intent.");
    for (const { id, ...intent } of newIntents) await store.set(p.intent(id), intent);
    const { version: policyVersion, ...policy } = await readJson<{ version: number } & Record<string, unknown>>("riskPolicy.json");
    if (policyVersion !== 1) throw new Error("Expected risk policy version 1.");

    // The help articles' source: a new human authored document. DLP must find nothing to mask in it.
    const helpBytes = await fs.readFile(path.join(SEED, "sources", `${HELP_SOURCE}.md`));
    const helpText = helpBytes.toString("utf8");
    if ((await guard.deidentify(helpText, wsId)).text !== helpText) throw new Error("The help source contains information DLP would mask.");
    const helpSections: Section[] = splitSections(helpText);
    const now = new Date();
    const at = now.toISOString();
    const helpSource: Source = {
      title: "Member services help topics",
      kb: "member_services",
      ownerId: PRIYA.personaId,
      sourceOfRecord: { system: "Member services knowledge library", reference: "MS HLP 005" },
      currentVersion: 1,
      status: "ready",
      diagnosis: { docType: "Help articles", quality: "good", issues: [], language: "en" },
      createdAt: at,
      updatedAt: at,
    };
    const helpVersion: SourceVersion = {
      gcsUri: `seed://sources/${HELP_SOURCE}.md`,
      rawHash: createHash("sha256").update(helpBytes).digest("hex"),
      scrubbedText: helpText,
      phiFindings: [],
      sections: helpSections,
      ingestedAt: at,
      ingestedBy: PRIYA.personaId,
    };
    await store.set(p.source(HELP_SOURCE), helpSource);
    await store.set(p.sourceVersion(HELP_SOURCE, 1), helpVersion);

    // The script library gained the contact script at its end; earlier sections must be unchanged.
    const library = await readJson<ScriptSeed>("scripts.json");
    const contact = library.units.find((u) => u.id === CONTACT_ID);
    if (!contact || library.units.at(-1)?.id !== CONTACT_ID) throw new Error("The contact script must be the last unit in seed/scripts.json.");
    const scriptText = libraryText(library);
    const oldLibrary = (await store.get<SourceVersion>(p.sourceVersion(SCRIPT_SOURCE, 1)))!;
    if (!scriptText.startsWith(oldLibrary.scrubbedText)) throw new Error("The script library text changed before the new entry.");
    const scriptSections = splitSections(scriptText);
    oldLibrary.sections.forEach((s, i) => {
      const n = scriptSections[i];
      if (!n || n.id !== s.id || n.hash !== s.hash || n.text !== s.text) throw new Error(`Script library section ${s.id} changed; only appending is allowed.`);
    });
    if ((await guard.deidentify(scriptText, wsId)).text !== scriptText) throw new Error("The script library contains information DLP would mask.");
    const libraryVersion: SourceVersion = {
      ...oldLibrary,
      rawHash: createHash("sha256").update(scriptText).digest("hex"),
      scrubbedText: scriptText,
      sections: scriptSections,
    };
    await store.set(p.sourceVersion(SCRIPT_SOURCE, 1), libraryVersion);

    // Drafts with live embeddings.
    type Draft = { id: string; lang: Lang; unit: Omit<Unit, "draftEmbedding">; text: string };
    const drafts: Draft[] = [];
    const base = (lang: Lang, intentId: string) => {
      const intent = newIntents.find((i) => i.id === intentId)!;
      return {
        kb: "member_services" as const,
        language: lang,
        intentIds: [intentId],
        domain: intent.domain,
        topic: intent.topic,
        subtopic: intent.subtopic,
        ownerId: PRIYA.personaId,
        version: 1,
        status: "draft" as const,
        published: null,
        retrievable: false,
        servingState: null,
        reviewBy: new Date(now.getTime() + REVIEW_DAYS * 86_400_000).toISOString(),
        expiresAt: null,
        canonicalOf: null,
        embeddingModel: process.env.EMBED_MODEL || "gemini-embedding-001",
        origin: "human_authored" as const,
        aiConfidence: 1,
        createdAt: at,
        updatedAt: at,
      };
    };
    ARTICLES.forEach((a, n) => {
      const section = helpSections.find((s) => s.heading === a.en.title);
      if (!section) throw new Error(`No source section for ${a.en.title}.`);
      for (const lang of ["en", "es"] as const) {
        const c = a[lang];
        const id = `u_${HELP_SOURCE}_v1_${n}_${lang}`;
        drafts.push({
          id,
          lang,
          text: unitText(c),
          unit: {
            ...base(lang, a.intentId),
            type: "article",
            variantGroupId: `vg_${HELP_SOURCE}_v1_${n}`,
            ...c,
            regulatedClass: "none",
            contentHash: contentHashOf(c),
            sourceRefs: [{ sourceId: HELP_SOURCE, sourceVersion: 1, sectionId: section.id, sectionHash: section.hash }],
            translationOf: lang === "es" ? `u_${HELP_SOURCE}_v1_${n}_en` : null,
            aiRationale: "Written by Member services as general information for members.",
          },
        });
      }
    });
    const contactSection = scriptSections.find((s) => s.heading === contact.en.title);
    if (!contactSection) throw new Error("No script library section for the contact script.");
    for (const lang of ["en", "es"] as const) {
      const c = { title: contact[lang].title, summary: contact[lang].summary, body: scriptBody(contact, contact[lang]) };
      drafts.push({
        id: `${CONTACT_ID}_${lang}`,
        lang,
        text: unitText(c),
        unit: {
          ...base(lang, contact.intentIds[0]),
          type: "script",
          variantGroupId: `vg_${CONTACT_ID}`,
          ...c,
          regulatedClass: contact.regulatedClass,
          contentHash: contentHashOf(c),
          sourceRefs: [{ sourceId: SCRIPT_SOURCE, sourceVersion: 1, sectionId: contactSection.id, sectionHash: contactSection.hash }],
          translationOf: lang === "es" ? `${CONTACT_ID}_en` : null,
          aiRationale: "Authored by Legal and Compliance in the compliance script library.",
        },
      });
    }
    const vectors = await getAi().embed(drafts.map((d) => d.text), wsId);
    for (const [i, d] of drafts.entries()) await store.set(p.unit(d.id), { ...d.unit, draftEmbedding: vectors[i] } satisfies Unit);

    // The real governance path, English first so each Spanish variant's parity check finds its original.
    const ordered = [...drafts.filter((d) => d.lang === "en"), ...drafts.filter((d) => d.lang === "es")];
    for (const d of ordered) {
      const run: CheckRun = await runChecks(wsId, await loadUnit(wsId, d.id));
      const fails = run.results.filter((r) => r.status === "fail");
      if (fails.length) throw new Error(`${d.id} fails checks: ${fails.map((f) => `${f.check}: ${f.detail}`).join(" | ")}`);
      console.log(`${d.id} checks: ${run.results.map((r) => `${r.check} ${r.status}${r.status === "warn" ? ` (${r.detail})` : ""}`).join(", ")}`);
      await submitUnit(wsId, d.id, PRIYA);
      const stages = requiredStages(d.unit);
      for (const stage of stages) {
        await decide(wsId, d.id, APPROVER[stage], { decision: "approved", comment: COMMENT[stage], ...(stage === "legal" ? { attestation: true } : {}) });
      }
      await publishUnit(wsId, d.id, APPROVER[stages[stages.length - 1]]);
      const published = await loadUnit(wsId, d.id);
      if (!published.retrievable || published.published?.embedding.length !== 768) throw new Error(`${d.id} did not publish with a 768 dimension embedding.`);
      console.log(`${d.id} published by ${APPROVER[stages[stages.length - 1]].personaId} after ${stages.join(", ")}`);
    }

    // Collect the new and changed documents in the seed's shape.
    const strip = <T extends { id?: string }>(d: T) => {
      const { id: _id, ...rest } = d;
      void _id;
      return rest;
    };
    /** New documents, whose timestamps move to the seed's generation time. */
    const added: Record<string, unknown> = {};
    /** Changed documents that keep their original timestamps. */
    const kept: Record<string, unknown> = {};
    added[`sources/${HELP_SOURCE}`] = helpSource;
    added[`sources/${HELP_SOURCE}/versions/1`] = helpVersion;
    kept[`sources/${SCRIPT_SOURCE}/versions/1`] = strip(libraryVersion as SourceVersion & { id?: string });
    for (const { id, ...intent } of newIntents) added[`intents/${id}`] = intent;
    kept["riskPolicy/1"] = policy;
    const ids = drafts.map((d) => d.id);
    for (const id of ids) {
      const u = (await store.get<Unit>(p.unit(id)))!;
      added[`units/${id}`] = {
        ...u,
        draftEmbedding: u.draftEmbedding ? round(u.draftEmbedding) : null,
        published: u.published ? { ...u.published, embedding: round(u.published.embedding) } : null,
      };
      for (const v of await store.list<Record<string, unknown>>(p.unitVersions(id))) added[`units/${id}/versions/${v.id}`] = strip(v);
    }
    for (const [rel, col] of [["checks", p.checks()], ["reviews", p.reviews()], ["edges", p.edges()], ["conflicts", p.conflicts()]] as const) {
      for (const d of await store.list<Record<string, unknown> & { id: string }>(col)) {
        if (ids.some((id) => d.id.includes(id)) || ids.some((id) => JSON.stringify(d).includes(`"${id}"`))) added[`${rel}/${d.id}`] = strip(d);
      }
    }

    for (const f of files) {
      // New documents read as made with the rest of the seed (the loader shifts all timestamps on load).
      const offset = Date.parse(f.seed.meta.generatedAt) - now.getTime();
      const docs = { ...f.seed.docs };
      const report: string[] = [];
      for (const [k, v] of Object.entries(added)) {
        if (k in docs) throw new Error(`${f.state}: ${k} already exists.`);
        report.push(`added ${k}`);
        docs[k] = shiftTimes(v, offset);
      }
      for (const [k, v] of Object.entries(kept)) {
        if (!(k in docs)) throw new Error(`${f.state}: ${k} is missing.`);
        report.push(`changed ${k}`);
        docs[k] = v;
      }
      const units = Object.entries(docs).filter(([k]) => /^units\/[^/]+$/.test(k)).map(([, v]) => v as Unit);
      const next: SeedFile = {
        meta: {
          ...f.seed.meta,
          counts: {
            ...f.seed.meta.counts,
            documents: Object.keys(docs).length,
            sources: Object.keys(docs).filter((k) => /^sources\/[^/]+$/.test(k)).length,
            units: units.length,
            published: units.filter((u) => u.retrievable).length,
            retired: units.filter((u) => u.status === "retired").length,
          },
        },
        docs,
      };
      // Every other document must be byte identical.
      for (const [k, v] of Object.entries(f.seed.docs)) {
        if (!(k in added) && !(k in kept) && JSON.stringify(next.docs[k]) !== JSON.stringify(v)) throw new Error(`${f.state}: ${k} would change.`);
      }
      await fs.writeFile(f.file, `${JSON.stringify(next)}\n`, "utf8");
      console.log(`\n${f.state}.json:\n  ${report.join("\n  ")}\n  counts ${JSON.stringify(next.meta.counts)}`);
    }
  } finally {
    await store.deleteCollectionTree(workspacePath(wsId));
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? (e.stack ?? e.message) : e);
  process.exit(1);
});
