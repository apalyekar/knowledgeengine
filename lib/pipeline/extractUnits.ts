import { createHash } from "node:crypto";
import { z } from "zod";
import { getAi, shouldUseFakes } from "@/lib/ai/ai";
import { getStore, type Store } from "@/lib/db/store";
import { ws } from "@/lib/db/paths";
import {
  RegulatedClass,
  type Edge,
  type Intent,
  type Section,
  type Unit,
  type UnitBody,
} from "@/lib/domain/schemas";
import { normalizeVerbatim } from "@/lib/guardrails/verbatim";
import { EXTRACT_SYSTEM, extractUser } from "@/lib/prompts/extract";
import { INGEST_COPY, ingestDetail } from "@/lib/copy/ingest";
import type { ExtractUnitsArgs, ExtractUnitsResult } from "./ingest";
import { defaultReviewBy, normalizeReviewSettings } from "@/lib/settings/reviewRules";
import { TranslationIncompleteError, translateUnit } from "./translate";

/** Without a taxonomy there is nothing to classify against, so confidence is capped. */
const NO_TAXONOMY_MAX_CONFIDENCE = 0.5;
const EDGE_CREATOR = "system:extraction";
const RELATION_KINDS = ["requires_disclaimer", "uses", "escalates_to"] as const;

export type IntentWithId = Intent & { id: string };
export type RejectedCandidate = { title: string; type: string; reason: string; missing: string[] };
export type ExtractUnitsOutcome = ExtractUnitsResult & { rejected: RejectedCandidate[] };

/**
 * normalizeVerbatim, then every run of spaces, tabs and single line breaks as one space. A blank line stays a
 * hard break (a paragraph mark), so a script line can never be matched across two paragraphs.
 */
const PARAGRAPH = "\u2029";
const squashWhitespace = (text: string) =>
  normalizeVerbatim(text)
    .replace(/\n[ \t]*\n\s*/g, PARAGRAPH)
    .replace(/[^\S\u2029]+/g, " ")
    .replace(/ ?\u2029 ?/g, PARAGRAPH)
    .trim();

/**
 * Each script line must appear in the source word for word. PDF and Word text wraps long lines, so a sentence
 * can break across lines in the source: whitespace is collapsed on both sides for this check only, while every
 * word and character must still match exactly. The stored lines and their approved hash are not changed by this.
 * Empty lines never count as a match.
 */
export function validateVerbatim(lines: string[], sourceText: string): { ok: boolean; missing: string[] } {
  const haystack = squashWhitespace(sourceText);
  const missing = lines.filter((l) => {
    const needle = squashWhitespace(l);
    return needle === "" || !haystack.includes(needle);
  });
  return { ok: lines.length > 0 && missing.length === 0, missing };
}

const TaskStepModel = z.object({
  id: z.string(),
  kind: z.enum(["instruction", "input", "lookup", "decision", "subtask", "escalate"]),
  text: z.string(),
  system: z.string().optional(),
  branches: z.array(z.object({ condition: z.string(), next: z.string() })).optional(),
  next: z.string().optional(),
});

/** Structured output schema: a union on `type`, with intent ids limited to the workspace taxonomy. */
export function candidatesSchema(intentIds: string[]) {
  const common = {
    title: z.string(),
    summary: z.string(),
    regulatedClass: RegulatedClass,
    intentIds: intentIds.length ? z.array(z.enum(intentIds as [string, ...string[]])) : z.array(z.string()).max(0),
    domain: z.string(),
    topic: z.string(),
    subtopic: z.string(),
    sectionIds: z.array(z.string()),
    rationale: z.string(),
    confidence: z.number().min(0).max(1),
    relations: z.array(z.object({ kind: z.enum(RELATION_KINDS), targetTitle: z.string() })),
  };
  return z.object({
    candidates: z.array(
      z.discriminatedUnion("type", [
        z.object({
          type: z.literal("article"),
          ...common,
          body: z.object({ sections: z.array(z.object({ heading: z.string(), text: z.string() })) }),
        }),
        z.object({
          type: z.literal("task"),
          ...common,
          body: z.object({
            trigger: z.string(),
            inputs: z.array(z.object({ name: z.string(), description: z.string() })),
            steps: z.array(TaskStepModel),
          }),
        }),
        z.object({
          type: z.literal("script"),
          ...common,
          body: z.object({
            usage: z.enum(["opening", "closing", "disclaimer"]),
            lines: z.array(z.object({ id: z.string(), text: z.string() })),
          }),
        }),
      ]),
    ),
  });
}
type Candidate = z.infer<ReturnType<typeof candidatesSchema>>["candidates"][number];

/** A line this short matches almost anywhere, so a substring check proves nothing. */
const MIN_VERBATIM_CHARS = 12;
const MIN_VERBATIM_WORDS = 3;
export const isTooShort = (line: string) =>
  line.trim().length < MIN_VERBATIM_CHARS || line.trim().split(/\s+/).length < MIN_VERBATIM_WORDS;

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const norm = (t: string) => t.trim().toLowerCase().replace(/\s+/g, " ");
const wordsOf = (s: string) => new Set(s.toLowerCase().match(/\p{L}+/gu) ?? []);

function bodyText(b: UnitBody): string {
  switch (b.type) {
    case "article":
      return b.sections.map((s) => `${s.heading}\n${s.text}`).join("\n");
    case "task":
      return [b.trigger, ...b.inputs.map((i) => `${i.name}: ${i.description}`), ...b.steps.map((s) => s.text)].join("\n");
    case "script":
      return b.lines.map((l) => l.text).join("\n");
  }
}

const embedText = (u: { title: string; summary: string; body: UnitBody }) =>
  `${u.title}\n${u.summary}\n${bodyText(u.body)}`;

/** The model's valid section ids, or the best overlapping section when it named none that exist. */
function refSections(c: Candidate, sections: Section[], body: UnitBody): Section[] {
  const byId = new Map(sections.map((s) => [s.id, s]));
  const named = [...new Set(c.sectionIds)].flatMap((id) => byId.get(id) ?? []);
  if (named.length) return named;
  const words = wordsOf(embedText({ title: c.title, summary: c.summary, body }));
  let best: { s: Section; n: number } | null = null;
  for (const s of sections) {
    const sw = wordsOf(s.text);
    let n = 0;
    for (const w of words) if (sw.has(w)) n++;
    if (n > 0 && (!best || n > best.n)) best = { s, n };
  }
  return best ? [best.s] : [];
}

function toBody(c: Candidate): UnitBody {
  switch (c.type) {
    case "article":
      return { type: "article", sections: c.body.sections };
    case "task":
      return { type: "task", trigger: c.body.trigger, inputs: c.body.inputs, steps: c.body.steps };
    case "script":
      return {
        type: "script",
        usage: c.body.usage,
        lines: c.body.lines.map((l, i) => ({
          id: l.id || `l${i + 1}`,
          text: l.text,
          verbatim: true as const,
          label: "Verbatim (Legal)" as const,
        })),
        // Empty until Legal approves. Approval computes hashVerbatim of the approved lines and sets it.
        approvedTextHash: "",
      };
  }
}

export type ExtractContext = ExtractUnitsArgs & {
  /** Defaults to the workspace taxonomy in the store. */
  intents?: IntentWithId[];
  store?: Store;
  now?: Date;
};

/**
 * Proposes units from a de identified source version and saves them as working copy drafts: English units,
 * a Spanish draft for each, and proposed edges. Ids derive from the source version, so a repeat run
 * overwrites. Nothing is saved unless every AI call succeeds. AI only creates drafts; it never approves
 * or publishes. Fits the `extractUnits` hook of runIngest.
 */
export async function extractUnits(ctx: ExtractContext): Promise<ExtractUnitsOutcome> {
  const store = ctx.store ?? getStore();
  const { wsId } = ctx;
  const ai = getAi();
  const intents = ctx.intents ?? (await store.list<Intent>(ws(wsId).intents()));
  const intentById = new Map(intents.map((i) => [i.id, i]));
  const now = ctx.now ?? new Date();
  const at = now.toISOString();
  // New units get the workspace's default review period for their type (Platform, Settings).
  const reviewRules = normalizeReviewSettings(await store.get<unknown>(ws(wsId).reviewSettings()));
  const prefix = `${ctx.sourceId}_v${ctx.version}`;

  const { data } = await ai.generate({
    system: EXTRACT_SYSTEM,
    user: extractUser({ kb: ctx.kb, text: ctx.text, sections: ctx.sections, intents }),
    schema: candidatesSchema(intents.map((i) => i.id)),
    temperature: 0,
    wsId,
  });

  // Scripts must quote the source exactly. Anything else is rejected and reported, never saved.
  const rejected: RejectedCandidate[] = [];
  const accepted: { c: Candidate; body: UnitBody }[] = [];
  const seenTitles = new Set<string>();
  for (const c of data.candidates) {
    if (seenTitles.has(norm(c.title))) continue;
    if (c.type === "script") {
      const lineTexts = c.body.lines.map((l) => l.text);
      const tooShort = lineTexts.filter(isTooShort);
      const v = validateVerbatim(lineTexts, ctx.text);
      if (tooShort.length) {
        rejected.push({ title: c.title, type: c.type, reason: INGEST_COPY.rejectShort, missing: tooShort });
        continue;
      }
      if (!v.ok) {
        rejected.push({
          title: c.title,
          type: c.type,
          reason: c.body.lines.length === 0 ? INGEST_COPY.rejectNoLines : INGEST_COPY.rejectVerbatim,
          missing: v.missing,
        });
        continue;
      }
    }
    seenTitles.add(norm(c.title));
    accepted.push({ c, body: toBody(c) });
  }

  // Translate and embed everything before saving, so a failure leaves nothing half written.
  // An incomplete translation drops only that unit's Spanish draft. Any other failure fails the step.
  const translations = await Promise.all(
    accepted.map(({ c, body }) =>
      translateUnit({ title: c.title, summary: c.summary, body }, wsId).catch((e: unknown) => {
        if (e instanceof TranslationIncompleteError) return null;
        throw e;
      }),
    ),
  );
  const drafts = accepted.map(({ c, body }, i) => ({
    c,
    en: { title: c.title, summary: c.summary, body },
    es: translations[i],
  }));
  const vectors = await ai.embed(
    drafts.flatMap((d) => (d.es ? [embedText(d.en), embedText(d.es)] : [embedText(d.en)])),
    wsId,
  );
  const vectorStart: number[] = [];
  let cursor = 0;
  for (const d of drafts) {
    vectorStart.push(cursor);
    cursor += d.es ? 2 : 1;
  }
  const noSpanish = drafts.filter((d) => !d.es).length;
  const embeddingModel = shouldUseFakes() ? "fake-embedding" : process.env.EMBED_MODEL || "gemini-embedding-001";

  const units: { id: string; unit: Unit }[] = [];
  drafts.forEach((d, i) => {
    const { c } = d;
    const intentIds = c.intentIds.filter((id) => intentById.has(id));
    const lead = intentById.get(intentIds[0] ?? "");
    const refs = refSections(c, ctx.sections, d.en.body).map((s) => ({
      sourceId: ctx.sourceId,
      sourceVersion: ctx.version,
      sectionId: s.id,
      sectionHash: s.hash,
    }));
    const variantGroupId = `vg_${prefix}_${i}`;
    const enId = `u_${prefix}_${i}_en`;
    const make = (
      lang: "en" | "es",
      content: { title: string; summary: string; body: UnitBody },
      vec: number[],
    ): Unit => ({
      type: c.type,
      kb: ctx.kb,
      language: lang,
      variantGroupId,
      title: content.title,
      summary: content.summary,
      body: content.body,
      // Verbatim scripts are always legal, whatever the model says.
      regulatedClass: c.type === "script" ? "legal" : c.regulatedClass,
      intentIds,
      domain: lead?.domain ?? c.domain,
      topic: lead?.topic ?? c.topic,
      subtopic: lead?.subtopic ?? c.subtopic,
      ownerId: ctx.actorId,
      version: 1,
      status: "draft",
      contentHash: sha(JSON.stringify({ title: content.title, summary: content.summary, body: content.body })),
      draftEmbedding: vec,
      published: null,
      retrievable: false,
      servingState: null,
      sourceRefs: refs,
      reviewBy: defaultReviewBy(c.type, reviewRules, now),
      expiresAt: null,
      canonicalOf: null,
      translationOf: lang === "es" ? enId : null,
      embeddingModel,
      origin: lang === "en" ? "ai_extracted" : "ai_translated",
      aiRationale: c.rationale,
      aiConfidence: intents.length ? c.confidence : Math.min(c.confidence, NO_TAXONOMY_MAX_CONFIDENCE),
      createdAt: at,
      updatedAt: at,
    });
    units.push({ id: enId, unit: make("en", d.en, vectors[vectorStart[i]]) });
    if (d.es) units.push({ id: `u_${prefix}_${i}_es`, unit: make("es", d.es, vectors[vectorStart[i] + 1]) });
  });

  // Edges between accepted units, matched by title, and mirrored between the Spanish siblings.
  const indexByTitle = new Map(drafts.map((d, i) => [norm(d.c.title), i]));
  const edges = new Map<string, Edge>();
  drafts.forEach((d, from) => {
    for (const r of d.c.relations) {
      const to = indexByTitle.get(norm(r.targetTitle));
      if (to === undefined || to === from) continue;
      const target = drafts[to].c.type;
      const ok =
        (r.kind === "requires_disclaimer" && d.c.type !== "script" && target === "script") ||
        (r.kind === "uses" && d.c.type === "task" && target === "article") ||
        (r.kind === "escalates_to" && d.c.type === "task");
      if (!ok) continue;
      for (const lang of ["en", "es"] as const) {
        if (lang === "es" && (!drafts[from].es || !drafts[to].es)) continue;
        edges.set(`e_${prefix}_${r.kind}_${from}_${to}_${lang}`, {
          from: `u_${prefix}_${from}_${lang}`,
          to: `u_${prefix}_${to}_${lang}`,
          type: r.kind,
          createdBy: EDGE_CREATOR,
        });
      }
    }
  });

  // Save. Clear this source version's earlier edges first so a repeat run leaves no stale links.
  for (const e of await store.list<Edge>(ws(wsId).edges())) {
    if (e.id.startsWith(`e_${prefix}_`)) await store.delete(ws(wsId).edge(e.id));
  }
  // Remove units of this source version that the new set no longer contains.
  const keep = new Set(units.map((u) => u.id));
  for (const u of await store.list<Unit>(ws(wsId).units())) {
    if (u.id.startsWith(`u_${prefix}_`) && !keep.has(u.id)) await store.deleteCollectionTree(ws(wsId).unit(u.id));
  }
  for (const { id, unit } of units) await store.set(ws(wsId).unit(id), unit);
  for (const [id, edge] of edges) await store.set(ws(wsId).edge(id), edge);

  const byType: Record<string, number> = {};
  for (const d of drafts) byType[d.c.type] = (byType[d.c.type] ?? 0) + 1;
  const count = drafts.length;
  const parts = Object.entries(byType)
    .map(([type, n]) => `${n} ${type}${n === 1 ? "" : "s"}`)
    .join(", ");
  const notes = [
    rejected.length ? ingestDetail.skipped(rejected.length, rejected[0].reason) : "",
    noSpanish ? ingestDetail.noSpanish(noSpanish) : "",
  ].filter(Boolean);
  const head = count === 0 ? INGEST_COPY.noUnits : ingestDetail.units(count, parts);
  const warning = notes.length ? `${head}. ${notes.join(". ")}` : count === 0 ? INGEST_COPY.noUnits : undefined;
  return { count, byType, unitIds: units.map((u) => u.id), ...(warning ? { warning } : {}), rejected };
}
