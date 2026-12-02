/**
 * Adds the member facing refill article ("Why a refill may not go through", English and Spanish) to the two
 * committed seed states without regenerating them. A full regeneration would re-extract every source with live
 * AI and change unrelated content, so this script changes only what the new article needs:
 *
 *   - the refill procedure's source version (seed/sources/refill-procedure.md gained a final section; the
 *     earlier sections and their hashes are checked to be unchanged), and
 *   - the new units, their versions, check runs and reviews, created by the real governance functions
 *     (checks, submit by the Author, peer approval and publish by the Reviewer) with live embeddings.
 *
 * Every other document in seed/generated/*.json stays byte identical; the script prints the documents it
 * added or changed and refuses to write if anything else differs.
 *
 * Run with: GCP_PROJECT_ID=answer-engine-demo AI=live STORE=memory npx tsx --conditions=react-server scripts/add-refill-article.ts
 */
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { getAi } from "../lib/ai/ai";
import { runChecks } from "../lib/checks";
import { unitText } from "../lib/checks/text";
import { workspacePath, ws } from "../lib/db/paths";
import { getStore } from "../lib/db/store";
import type { ArticleBody, CheckRun, Intent, Section, SourceVersion, Unit } from "../lib/domain/schemas";
import { contentHashOf, loadUnit, type Actor } from "../lib/governance/common";
import { decide } from "../lib/governance/reviews";
import { publishUnit, submitUnit } from "../lib/governance/workflow";
import { getGuard } from "../lib/guardrails/guard";
import { splitSections } from "../lib/pipeline/sections";
import { seedWorkspace, type SeedFile } from "../lib/workspace/seed";

const ROOT = process.cwd();
const OUT = path.join(ROOT, "seed", "generated");
const SOURCE_ID = "refill-procedure";
const SECTION_HEADING = "When a refill does not go through";
const BASE_ID = "u_refill-procedure_v1_1";
const REVIEW_DAYS = 180;
const PRIYA: Actor = { personaId: "priya", role: "author" };
const MARCUS: Actor = { personaId: "marcus", role: "reviewer" };

type Content = { title: string; summary: string; body: ArticleBody };

const CONTENT: Record<"en" | "es", Content> = {
  en: {
    title: "Why a refill may not go through",
    summary: "Common reasons a refill is refused or delayed, and what a member can do next.",
    body: {
      type: "article",
      sections: [
        {
          heading: "Common reasons",
          text:
            "A refill can be refused or delayed for a few common reasons. It may be too soon to refill, because the plan covers a new fill only after most of the last supply has been used. The drug may need prior authorization, which means the prescriber must send information to the plan before the plan can cover it. The prescription may have expired or have no refills left, so it can no longer be filled as written. The plan may also set a quantity limit, which covers only a set amount of some drugs at one time.",
        },
        {
          heading: "What you can do next",
          text:
            "If it is too soon to refill, ask for the earliest date the refill can be filled. If prior authorization is needed, ask your prescriber to send the request to the plan. If the prescription has expired or has no refills left, ask your prescriber for a new prescription. If a quantity limit applies, your prescriber can ask the plan for an exception. To learn why a refill of your own was refused, sign in or call Member Services.",
        },
      ],
    },
  },
  es: {
    title: "Por qué un resurtido puede no completarse",
    summary: "Razones comunes por las que se rechaza o se retrasa un resurtido, y lo que un miembro puede hacer después.",
    body: {
      type: "article",
      sections: [
        {
          heading: "Razones comunes",
          text:
            "Un resurtido puede rechazarse o retrasarse por algunas razones comunes. Puede ser demasiado pronto para resurtir, porque el plan cubre un nuevo surtido solo después de que se haya usado la mayor parte del suministro anterior. El medicamento puede necesitar autorización previa, lo que significa que el recetador debe enviar información al plan antes de que el plan pueda cubrirlo. La receta puede haber vencido o no tener surtidos restantes, por lo que ya no se puede surtir como está escrita. El plan también puede fijar un límite de cantidad, que cubre solo una cantidad determinada de algunos medicamentos a la vez.",
        },
        {
          heading: "Lo que puede hacer después",
          text:
            "Si es demasiado pronto para resurtir, pregunte la fecha más próxima en que se puede surtir. Si se necesita autorización previa, pida a su recetador que envíe la solicitud al plan. Si la receta venció o no tiene surtidos restantes, pida a su recetador una receta nueva. Si se aplica un límite de cantidad, su recetador puede pedir al plan una excepción. Para saber por qué se rechazó un resurtido suyo, inicie sesión o llame a Servicios para Miembros.",
        },
      ],
    },
  },
};

const round = (v: number[]) => v.map((x) => Math.round(x * 1e6) / 1e6);
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

/** Moves every ISO timestamp in a document by `ms`, so new documents read as made with the rest of the seed. */
function shiftTimes<T>(value: T, ms: number): T {
  if (typeof value === "string") return (ISO.test(value) ? new Date(Date.parse(value) + ms).toISOString() : value) as T;
  if (Array.isArray(value)) return value.map((v) => shiftTimes(v, ms)) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shiftTimes(v, ms)])) as T;
  return value;
}

async function main(): Promise<void> {
  if (process.env.AI !== "live" || process.env.STORE !== "memory") throw new Error("Run with AI=live STORE=memory.");
  const store = getStore();
  const wsId = `refillart${randomBytes(6).toString("hex")}`;
  process.env.PRESENTER_WORKSPACE_IDS = [process.env.PRESENTER_WORKSPACE_IDS, wsId].filter(Boolean).join(",");
  const p = ws(wsId);
  const files = await Promise.all(
    (["initial", "published"] as const).map(async (state) => {
      const file = path.join(OUT, `${state}.json`);
      const raw = await fs.readFile(file, "utf8");
      return { state, file, raw, seed: JSON.parse(raw) as SeedFile };
    }),
  );
  if (files[1].seed.docs[`units/${BASE_ID}_en`]) throw new Error("The refill article is already in the seed.");

  try {
    await seedWorkspace(wsId, "published", store);

    // The source gained a final section; earlier sections must be unchanged so existing units keep their refs.
    const bytes = await fs.readFile(path.join(ROOT, "seed", "sources", `${SOURCE_ID}.md`));
    const text = bytes.toString("utf8");
    const old = (await store.get<SourceVersion>(p.sourceVersion(SOURCE_ID, 1)))!;
    const sections: Section[] = splitSections(text);
    old.sections.forEach((s, i) => {
      const n = sections[i];
      if (!n || n.id !== s.id || n.hash !== s.hash || n.text !== s.text) throw new Error(`Section ${s.id} changed; only appending is allowed.`);
    });
    const section = sections.find((s) => s.heading === SECTION_HEADING);
    if (!section) throw new Error("The new section is missing from the source document.");
    const scrub = await getGuard().deidentify(text, wsId);
    if (scrub.text !== text) throw new Error("The new source text contains information DLP would mask.");
    const version: SourceVersion = {
      ...old,
      rawHash: createHash("sha256").update(bytes).digest("hex"),
      scrubbedText: text,
      sections,
    };
    await store.set(p.sourceVersion(SOURCE_ID, 1), version);

    // Draft units with live embeddings, then the real governance path: checks, submit, peer approval, publish.
    const intent = (await store.get<Intent>(p.intent("rx_refill")))!;
    const vectors = await getAi().embed((["en", "es"] as const).map((l) => unitText(CONTENT[l])), wsId);
    const now = new Date();
    const at = now.toISOString();
    for (const [i, lang] of (["en", "es"] as const).entries()) {
      const c = CONTENT[lang];
      const unit: Unit = {
        type: "article",
        kb: "pharmacy",
        language: lang,
        variantGroupId: `vg_refill-procedure_v1_1`,
        ...c,
        regulatedClass: "none",
        intentIds: ["rx_refill"],
        domain: intent.domain,
        topic: intent.topic,
        subtopic: intent.subtopic,
        ownerId: PRIYA.personaId,
        version: 1,
        status: "draft",
        contentHash: contentHashOf(c),
        draftEmbedding: vectors[i],
        published: null,
        retrievable: false,
        servingState: null,
        sourceRefs: [{ sourceId: SOURCE_ID, sourceVersion: 1, sectionId: section.id, sectionHash: section.hash }],
        reviewBy: new Date(now.getTime() + REVIEW_DAYS * 86_400_000).toISOString(),
        expiresAt: null,
        canonicalOf: null,
        translationOf: lang === "es" ? `${BASE_ID}_en` : null,
        embeddingModel: process.env.EMBED_MODEL || "gemini-embedding-001",
        origin: "human_authored",
        aiRationale: "Written by Pharmacy operations as general member information in the refill procedure.",
        aiConfidence: 1,
        createdAt: at,
        updatedAt: at,
      };
      await store.set(p.unit(`${BASE_ID}_${lang}`), unit);
    }
    for (const lang of ["en", "es"] as const) {
      const id = `${BASE_ID}_${lang}`;
      const run: CheckRun = await runChecks(wsId, await loadUnit(wsId, id));
      const fails = run.results.filter((r) => r.status === "fail");
      if (fails.length) throw new Error(`${id} fails checks: ${fails.map((f) => `${f.check}: ${f.detail}`).join(" | ")}`);
      console.log(`${id} checks: ${run.results.map((r) => `${r.check} ${r.status}`).join(", ")}`);
      await submitUnit(wsId, id, PRIYA);
      await decide(wsId, id, MARCUS, { decision: "approved", comment: "Accurate and clear. Approved." });
      await publishUnit(wsId, id, MARCUS);
      const published = await loadUnit(wsId, id);
      if (!published.retrievable || published.published?.embedding.length !== 768) throw new Error(`${id} did not publish with a 768 dimension embedding.`);
    }

    // Collect the new and changed documents in the seed's shape.
    const added: Record<string, unknown> = {};
    const strip = <T extends { id?: string }>(d: T) => {
      const { id: _id, ...rest } = d;
      void _id;
      return rest;
    };
    added[`sources/${SOURCE_ID}/versions/1`] = strip(version as SourceVersion & { id?: string });
    for (const lang of ["en", "es"] as const) {
      const id = `${BASE_ID}_${lang}`;
      const u = (await store.get<Unit>(p.unit(id)))!;
      added[`units/${id}`] = {
        ...u,
        draftEmbedding: u.draftEmbedding ? round(u.draftEmbedding) : null,
        published: u.published ? { ...u.published, embedding: round(u.published.embedding) } : null,
      };
      for (const v of await store.list<Record<string, unknown>>(p.unitVersions(id))) added[`units/${id}/versions/${v.id}`] = strip(v);
    }
    for (const [rel, col] of [["checks", p.checks()], ["reviews", p.reviews()], ["edges", p.edges()]] as const) {
      for (const d of await store.list<Record<string, unknown> & { id: string }>(col)) {
        if (d.id.includes(BASE_ID)) added[`${rel}/${d.id}`] = strip(d);
      }
    }

    for (const f of files) {
      // New documents read as made with the rest of the seed (the loader shifts all timestamps on load).
      const offset = Date.parse(f.seed.meta.generatedAt) - now.getTime();
      const docs = { ...f.seed.docs };
      const report: string[] = [];
      for (const [k, v] of Object.entries(added)) {
        const doc = k.startsWith("sources/") ? v : shiftTimes(v, offset);
        report.push(`${k in docs ? "changed" : "added"} ${k}`);
        docs[k] = doc;
      }
      const units = Object.entries(docs).filter(([k]) => /^units\/[^/]+$/.test(k)).map(([, v]) => v as Unit);
      const next: SeedFile = {
        meta: {
          ...f.seed.meta,
          counts: {
            ...f.seed.meta.counts,
            documents: Object.keys(docs).length,
            units: units.length,
            published: units.filter((u) => u.retrievable).length,
          },
        },
        docs,
      };
      // Every other document must be byte identical.
      for (const [k, v] of Object.entries(f.seed.docs)) {
        if (!(k in added) && JSON.stringify(next.docs[k]) !== JSON.stringify(v)) throw new Error(`${f.state}: ${k} would change.`);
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
