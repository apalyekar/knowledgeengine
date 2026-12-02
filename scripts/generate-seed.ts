/**
 * Builds the two committed demo states (spec 7.2) by running the real pipeline and governance code against
 * live Vertex AI on a scratch workspace in the memory store, then writes seed/generated/{initial,published}.json.
 *
 *   initial:   refill procedure and call scripts ingested, reviewed and published in English and Spanish;
 *              high risk scripts and tasks (seed/scripts.json) published; Rx explainer and vendor FAQ not ingested.
 *   published: initial plus the Rx explainer ingested, fixed, merged, approved by the matching personas and
 *              published in English and Spanish.
 *
 * Every step acts as a demo persona through the same functions the app uses, so the published state is
 * genuinely governed. Audit events and ingest jobs from the run are not copied into the seed.
 *
 * Run with: GCP_PROJECT_ID=answer-engine-demo AI=live STORE=memory npx tsx --conditions=react-server scripts/generate-seed.ts
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { getAi, UpstreamError } from "../lib/ai/ai";
import { runChecks } from "../lib/checks";
import { unitText } from "../lib/checks/text";
import { workspacePath, ws } from "../lib/db/paths";
import { getStore } from "../lib/db/store";
import type { CheckRun, IngestJob, Intent, Section, Source, SourceVersion, TaskBody, Unit, UnitBody } from "../lib/domain/schemas";
import { contentHashOf, loadUnit, type Actor } from "../lib/governance/common";
import { mergeUnitsReturning, recommendCanonical } from "../lib/governance/merge";
import { decide, requiredStages, type Stage } from "../lib/governance/reviews";
import { duplicateEvidence, editUnit, publishUnit, submitUnit } from "../lib/governance/workflow";
import { getGuard } from "../lib/guardrails/guard";
import { loadJob, runIngest, slugify } from "../lib/pipeline/ingest";
import { readSample, type SampleKey } from "../lib/pipeline/samples";
import { splitSections } from "../lib/pipeline/sections";
import { translateUnit } from "../lib/pipeline/translate";
import { DEFAULT_ANSWER_DISPLAY } from "../lib/settings/displayRules";
import { DEFAULT_REVIEW_SETTINGS, defaultReviewBy } from "../lib/settings/reviewRules";
import type { SeedFile, SeedState } from "../lib/workspace/seed";

const ROOT = process.cwd();
const SEED = path.join(ROOT, "seed");
const OUT = path.join(SEED, "generated");

const A = {
  priya: { personaId: "priya", role: "author" },
  marcus: { personaId: "marcus", role: "reviewer" },
  dana: { personaId: "dana", role: "legal" },
  lena: { personaId: "lena", role: "clinical" },
} as const satisfies Record<string, Actor>;
const APPROVER: Record<Stage, Actor> = { peer: A.marcus, legal: A.dana, clinical: A.lena };
const COMMENT: Record<Stage, string> = {
  peer: "Accurate and clear. Approved.",
  legal: "Wording matches the approved text. Approved with attestation.",
  clinical: "Clinically accurate. Approved.",
};

/** Source of record references for the sample sources (made up). */
const REFERENCES: Record<SampleKey, string> = {
  rx: "RX PRC 014",
  refill: "RX REF 007",
  scripts: "MS SCR 002",
  vendorFaq: "VND FAQ 003",
};

const store = getStore();
const wsId = `seedgen${randomBytes(6).toString("hex")}`;
const p = ws(wsId);
const log = (...a: unknown[]) => console.log(...a);
const scriptedEdits: string[] = [];

function assertLive(): void {
  if (process.env.AI !== "live" || !process.env.GCP_PROJECT_ID) {
    throw new Error("Run against live Vertex: set GCP_PROJECT_ID and AI=live.");
  }
  if (process.env.STORE !== "memory") throw new Error("Set STORE=memory so the scratch workspace never reaches Firestore.");
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Vertex returns 429 under shared quota bursts. Calls that fail before writing anything are retried with
 * backoff; nothing here retries a call that may have committed.
 */
async function withRetry<T>(label: string, fn: () => Promise<T>, attempts = 6): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (!(e instanceof UpstreamError) || i >= attempts - 1) throw e;
      const wait = 5000 * 2 ** i;
      log(`  retry ${label} in ${wait / 1000}s: ${e.message}`);
      await sleep(wait);
    }
  }
}

async function readJson<T>(file: string): Promise<T> {
  return JSON.parse(await fs.readFile(path.join(SEED, file), "utf8")) as T;
}

// Workspace configuration: taxonomy, thresholds and the approved risk policy.
async function configure(): Promise<void> {
  const now = new Date().toISOString();
  await store.set(workspacePath(wsId), { createdAt: now, lastSeenAt: now });
  const { intents } = await readJson<{ intents: (Intent & { id: string })[] }>("taxonomy.json");
  for (const { id, ...intent } of intents) await store.set(p.intent(id), intent);
  await store.set(p.thresholds(), await readJson("thresholds.json"));
  await store.set(p.reviewSettings(), DEFAULT_REVIEW_SETTINGS);
  await store.set(p.answerDisplay(), DEFAULT_ANSWER_DISPLAY);
  await store.set(p.advocateExamples(), await readJson("advocateExamples.json"));
  const { version, ...policy } = await readJson<{ version: number } & Record<string, unknown>>("riskPolicy.json");
  await store.set(p.riskPolicy(version), policy);
}

const sourceUnits = async (sourceId: string) =>
  (await store.list<Unit>(p.units())).filter((u) => u.sourceRefs.some((r) => r.sourceId === sourceId));

async function ingest(key: SampleKey): Promise<string[]> {
  const sample = await readSample(key);
  if (!sample) throw new Error(`Sample ${key} is missing.`);
  const jobId = randomUUID();
  let job: IngestJob | undefined;
  // An upstream failure leaves the job interrupted; it resumes from the step that stopped.
  for (let attempt = 0; attempt < 6; attempt++) {
    const saved = job ? await loadJob(wsId, jobId) : null;
    const resumeFrom = saved?.interrupted
      ? saved.steps.find((s) => s.status !== "passed" && s.status !== "warning")?.name
      : undefined;
    if (job && !resumeFrom) break;
    if (job) {
      log(`  resume ${sample.name} from ${resumeFrom} in ${5 * 2 ** attempt}s`);
      await sleep(5000 * 2 ** attempt);
    }
    job = await runIngest(
      {
        wsId,
        actorId: A.priya.personaId,
        actorRole: A.priya.role,
        kb: sample.kb,
        sourceOfRecord: REFERENCES[key],
        file: { name: sample.name, bytes: sample.bytes },
        jobId,
        ...(resumeFrom ? { resumeFrom } : {}),
      },
      () => {},
    );
    if (job.status === "passed" || job.status === "warning") break;
  }
  if (!job) throw new Error("Ingest did not run.");
  log(`\nIngest ${sample.name} (${sample.kb}): ${job.status}`);
  for (const s of job.steps) log(`  ${s.name.padEnd(17)} ${s.status.padEnd(8)} ${s.detail ?? ""}`);
  if (job.status === "stopped" || job.status === "pending") throw new Error(`Ingest of ${sample.name} did not finish.`);
  return (await loadJob(wsId, jobId))!.unitIds;
}

const failing = (run: CheckRun) => run.results.filter((r) => r.status === "fail");

/**
 * The scripted human fix for tour step 1: a decision step the source leaves without outcomes gets the two
 * outcomes the source states (preferred network pharmacy or a standard one that may charge more), and a step
 * pointing at a missing step loses that link.
 */
function fixTask(body: TaskBody): TaskBody | null {
  const ids = new Set(body.steps.map((s) => s.id));
  let changed = false;
  const steps = body.steps.flatMap((s, i) => {
    const out = { ...s };
    if (out.next && !ids.has(out.next)) {
      delete out.next;
      changed = true;
    }
    if (out.branches) {
      const kept = out.branches.filter((b) => ids.has(b.next));
      if (kept.length !== out.branches.length) {
        out.branches = kept;
        changed = true;
      }
    }
    if (out.kind === "decision" && (out.branches?.length ?? 0) === 0) {
      const after = body.steps[i + 1]?.id;
      if (!/pharmacy/i.test(out.text) || !after) return [out];
      const standardId = `${out.id}b`;
      out.branches = [
        { condition: "The member uses a preferred network pharmacy", next: after },
        { condition: "The member uses a standard network pharmacy", next: standardId },
      ];
      delete out.next;
      changed = true;
      return [
        out,
        {
          id: standardId,
          kind: "instruction" as const,
          text: "Tell the member that a standard network pharmacy may charge more than the amounts for the tier.",
          next: after,
        },
      ];
    }
    return [out];
  });
  return changed ? { ...body, steps } : null;
}

const NAME_TOKEN = "[PERSON_NAME]";

/**
 * Cloud DLP can read a Spanish imperative at the start of a sentence ("Lea", "Marque") as a first name. The
 * author's fix is to soften the sentence: "Lea el guion" becomes "Por favor, lea el guion". Only a masked word
 * at the start of a field is reworded; anything else is left for a person to look at.
 */
async function rewordNameFalsePositives(
  unit: Unit & { id: string },
): Promise<{ content: { title: string; summary: string; body: UnitBody }; words: string[] } | null> {
  const words: string[] = [];
  const fix = async (value: string): Promise<string> => {
    const masked = (await getGuard().deidentify(value, wsId)).text;
    if (masked === value) return value;
    if (!masked.startsWith(NAME_TOKEN) || masked.indexOf(NAME_TOKEN, 1) !== -1) throw new Error(`Cannot reword: ${masked}`);
    const rest = masked.slice(NAME_TOKEN.length);
    const word = value.slice(0, value.length - rest.length);
    words.push(word);
    return `Por favor, ${word.charAt(0).toLowerCase()}${word.slice(1)}${rest}`;
  };
  const walk = async (v: unknown, key = ""): Promise<unknown> => {
    if (typeof v === "string") return ["text", "title", "summary", "heading", "trigger", "description", "condition", "name"].includes(key) ? fix(v) : v;
    // One field at a time: usage counting is a transaction, and parallel calls contend on it.
    if (Array.isArray(v)) {
      const out: unknown[] = [];
      for (const x of v) out.push(await walk(x, key));
      return out;
    }
    if (v && typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) out[k] = await walk(x, k);
      return out;
    }
    return v;
  };
  try {
    const content = (await walk({ title: unit.title, summary: unit.summary, body: unit.body })) as {
      title: string;
      summary: string;
      body: UnitBody;
    };
    return words.length ? { content, words } : null;
  } catch (e) {
    log(`  ${unit.id}: ${(e as Error).message}`);
    return null;
  }
}

/** Fixes what an author would fix by hand, as Priya through editUnit. Returns false when nothing applies. */
async function scriptedFix(unit: Unit & { id: string }, run: CheckRun): Promise<boolean> {
  const fails = failing(run);
  const checks = new Set(fails.map((f) => f.check));
  if (unit.language === "en" && unit.body.type === "task" && [...checks].every((c) => c === "completeness")) {
    const body = fixTask(unit.body);
    if (!body) return false;
    await editUnit(wsId, unit.id, A.priya, { body, changeSummary: "Added the missing decision outcomes." });
    scriptedEdits.push(`${unit.id}: added the missing decision outcomes (completeness)`);
    return true;
  }
  if (unit.language === "es" && [...checks].every((c) => c === "phi")) {
    const patch = await rewordNameFalsePositives(unit);
    if (!patch) return false;
    await editUnit(wsId, unit.id, A.priya, { ...patch.content, changeSummary: "Reworded a sentence the PHI check read as a name." });
    scriptedEdits.push(`${unit.id}: reworded ${patch.words.map((w) => `"${w}"`).join(", ")}, which Cloud DLP read as a name (phi)`);
    return true;
  }
  if (unit.language === "es" && unit.translationOf && [...checks].every((c) => c === "completeness")) {
    // The Spanish draft follows its fixed English original: translate the English body again.
    const en = await loadUnit(wsId, unit.translationOf);
    const es = await withRetry("translate", () => translateUnit({ title: en.title, summary: en.summary, body: en.body }, wsId));
    await editUnit(wsId, unit.id, A.priya, {
      title: es.title,
      summary: es.summary,
      body: es.body,
      changeSummary: "Updated to match the English version.",
    });
    const why = fails.map((f) => `${f.check}${f.evidence ? ` ${f.evidence}` : ""}`).join(", ");
    scriptedEdits.push(`${unit.id}: Spanish draft regenerated from the English version (${why})`);
    return true;
  }
  return false;
}

/** Submit, approve each required stage with the matching persona, then publish as the final approver. */
async function govern(unitId: string): Promise<void> {
  let unit = await loadUnit(wsId, unitId);
  if (unit.status === "retired" || unit.published?.version === unit.version) return;
  let run = await withRetry("checks", () => runChecks(wsId, unit));
  for (let attempt = 0; attempt < 3 && failing(run).length && (await scriptedFix(unit, run)); attempt++) {
    unit = await loadUnit(wsId, unitId);
    run = await withRetry("checks", () => runChecks(wsId, unit));
  }
  const fails = failing(run);
  if (fails.length) {
    if (fails.some((f) => f.check === "phi")) {
      // Shows which words Cloud DLP masked, so the sample wording can be adjusted.
      const text = unitText(unit);
      const masked = (await getGuard().deidentify(text, wsId)).text.split("\n");
      text.split("\n").forEach((line, i) => line !== masked[i] && log(`  DLP masked: "${masked[i]}"`));
    }
    throw new Error(`${unitId} has failing checks: ${fails.map((f) => `${f.check}: ${f.detail}`).join(" | ")}`);
  }
  await withRetry("submit", () => submitUnit(wsId, unitId, A.priya));
  const stages = requiredStages(unit);
  for (const stage of stages) {
    await decide(wsId, unitId, APPROVER[stage], {
      decision: "approved",
      comment: COMMENT[stage],
      ...(stage === "legal" ? { attestation: true } : {}),
    });
  }
  await withRetry("publish", () => publishUnit(wsId, unitId, APPROVER[stages[stages.length - 1]]));
}

/** English first, so each Spanish variant's parity check finds its published original. */
async function governAll(unitIds: string[]): Promise<void> {
  const ordered = [...unitIds.filter((id) => id.endsWith("_en")), ...unitIds.filter((id) => !id.endsWith("_en"))];
  for (const id of ordered) await govern(id);
}

type ScriptSeed = {
  source: { id: string; title: string; kb: Unit["kb"]; sourceOfRecord: Source["sourceOfRecord"] };
  units: {
    id: string;
    type: "script" | "task";
    usage?: "opening" | "closing" | "disclaimer";
    regulatedClass: Unit["regulatedClass"];
    intentIds: string[];
    en: Content;
    es: Content;
  }[];
};
type Content = {
  title: string;
  summary: string;
  lines?: string[];
  trigger?: string;
  inputs?: TaskBody["inputs"];
  steps?: TaskBody["steps"];
};

function bodyOf(u: ScriptSeed["units"][number], c: Content): UnitBody {
  if (u.type === "script") {
    return {
      type: "script",
      usage: u.usage ?? "closing",
      lines: (c.lines ?? []).map((text, i) => ({ id: `l${i + 1}`, text, verbatim: true, label: "Verbatim (Legal)" })),
      approvedTextHash: "",
    };
  }
  return { type: "task", trigger: c.trigger ?? "", inputs: c.inputs ?? [], steps: c.steps ?? [] };
}

/**
 * The high risk scripts and tasks are human authored in the compliance script library (seed/scripts.json),
 * with their own source of record. They are saved as drafts, then reviewed and published like any unit.
 */
async function authorRiskUnits(): Promise<string[]> {
  const seed = await readJson<ScriptSeed>("scripts.json");
  const intents = new Map((await store.list<Intent>(p.intents())).map((i) => [i.id, i]));
  const now = new Date();
  const at = now.toISOString();
  const text = [
    `# ${seed.source.title}`,
    ...seed.units.map((u) => {
      const body = bodyOf(u, u.en);
      return `## ${u.en.title}\n\n${unitText({ title: u.en.title, summary: u.en.summary, body }).split("\n").slice(1).join("\n")}`;
    }),
  ].join("\n\n");
  const sections: Section[] = splitSections(text);
  const source: Source = {
    title: seed.source.title,
    kb: seed.source.kb,
    ownerId: A.priya.personaId,
    sourceOfRecord: seed.source.sourceOfRecord,
    currentVersion: 1,
    status: "ready",
    diagnosis: { docType: "Script library", quality: "good", issues: [], language: "en" },
    createdAt: at,
    updatedAt: at,
  };
  const version: SourceVersion = {
    gcsUri: "seed://scripts.json",
    rawHash: createHash("sha256").update(text).digest("hex"),
    scrubbedText: text,
    phiFindings: [],
    sections,
    ingestedAt: at,
    ingestedBy: A.priya.personaId,
  };
  await store.set(p.source(seed.source.id), source);
  await store.set(p.sourceVersion(seed.source.id, 1), version);

  const drafts = seed.units.flatMap((u) =>
    (["en", "es"] as const).map((lang) => {
      const c = u[lang];
      return { u, lang, id: `${u.id}_${lang}`, content: { title: c.title, summary: c.summary, body: bodyOf(u, c) } };
    }),
  );
  const vectors = await withRetry("embed", () => getAi().embed(drafts.map((d) => unitText(d.content)), wsId));
  const embeddingModel = process.env.EMBED_MODEL || "gemini-embedding-001";
  const ids: string[] = [];
  const writes = drafts.map((d, i) => {
    const section = sections.find((s) => s.heading === d.u.en.title);
    if (!section) throw new Error(`No section for ${d.u.id}`);
    const lead = intents.get(d.u.intentIds[0]);
    const unit: Unit = {
      type: d.u.type,
      kb: seed.source.kb,
      language: d.lang,
      variantGroupId: `vg_${d.u.id}`,
      ...d.content,
      regulatedClass: d.u.regulatedClass,
      intentIds: d.u.intentIds,
      domain: lead?.domain ?? "",
      topic: lead?.topic ?? "",
      subtopic: lead?.subtopic ?? "",
      ownerId: A.priya.personaId,
      version: 1,
      status: "draft",
      contentHash: contentHashOf(d.content),
      draftEmbedding: vectors[i],
      published: null,
      retrievable: false,
      servingState: null,
      sourceRefs: [{ sourceId: seed.source.id, sourceVersion: 1, sectionId: section.id, sectionHash: section.hash }],
      reviewBy: defaultReviewBy(d.u.type, DEFAULT_REVIEW_SETTINGS, now),
      expiresAt: null,
      canonicalOf: null,
      translationOf: d.lang === "es" ? `${d.u.id}_en` : null,
      embeddingModel,
      origin: "human_authored",
      aiRationale: "Authored by Legal and Compliance in the compliance script library.",
      aiConfidence: 1,
      createdAt: at,
      updatedAt: at,
    };
    ids.push(d.id);
    return store.set(p.unit(d.id), unit);
  });
  await Promise.all(writes);
  return ids;
}

/**
 * Tour step 3: the Rx disclaimer is a near duplicate of the call script disclaimer. Legal merges each flagged
 * pair, keeping the recommended canonical unit. A conflict, or a pair inside the Rx source, stops the run so
 * the sample wording can be corrected.
 */
async function mergeFlagged(rxIds: string[]): Promise<string[]> {
  const merges: string[] = [];
  for (const id of rxIds) {
    const unit = await loadUnit(wsId, id);
    if (unit.status === "retired") continue;
    const ev = await duplicateEvidence(wsId, id, unit.version);
    if (!ev) continue;
    const other = await loadUnit(wsId, ev.otherUnitId);
    if (other.status === "retired") continue;
    log(`  flag ${id} ~ ${other.id}: ${ev.kind}, ${ev.difference}, cosine ${ev.cosine}`);
    if (rxIds.includes(other.id)) throw new Error(`Duplicate inside the Rx source: ${id} and ${other.id}. Adjust the sample.`);
    if (ev.difference === "conflicting_facts") throw new Error(`Conflicting facts between ${id} and ${other.id}. Adjust the sample.`);
    const canonicalId = await recommendCanonical(wsId, id, other.id);
    const retiredId = canonicalId === id ? other.id : id;
    const actor = unit.type === "script" || unit.regulatedClass === "legal" ? A.dana : unit.regulatedClass === "clinical" ? A.lena : A.marcus;
    await mergeUnitsReturning(wsId, actor, { canonicalId, retiredId });
    merges.push(`${retiredId} merged into ${canonicalId} by ${actor.personaId} (${ev.difference}, cosine ${ev.cosine})`);
  }
  return merges;
}

const round = (v: number[]) => v.map((x) => Math.round(x * 1e6) / 1e6);

/** Every document of the scratch workspace that a visitor's workspace starts with, keyed by relative path. */
async function snapshot(state: SeedState): Promise<SeedFile> {
  const docs: Record<string, unknown> = {};
  const put = (rel: string, data: Record<string, unknown>) => {
    const { id: _id, ...rest } = data;
    void _id;
    docs[rel] = rest;
  };
  const sources = await store.list<Source>(p.sources());
  for (const s of sources) {
    put(`sources/${s.id}`, s);
    for (const v of await store.list<SourceVersion>(p.sourceVersions(s.id))) {
      const gcsUri = v.gcsUri.startsWith("seed://") ? v.gcsUri : `seed://sources/${s.id}.md`;
      put(`sources/${s.id}/versions/${v.id}`, { ...v, gcsUri });
    }
  }
  for (const u of await store.list<Unit>(p.units())) {
    put(`units/${u.id}`, {
      ...u,
      draftEmbedding: u.draftEmbedding ? round(u.draftEmbedding) : null,
      published: u.published ? { ...u.published, embedding: round(u.published.embedding) } : null,
    });
    for (const v of await store.list<Record<string, unknown>>(p.unitVersions(u.id))) put(`units/${u.id}/versions/${v.id}`, v);
  }
  const flat: [string, string][] = [
    ["intents", p.intents()],
    ["edges", p.edges()],
    ["checks", p.checks()],
    ["reviews", p.reviews()],
    ["conflicts", p.conflicts()],
    ["settings", p.settings()],
    ["riskPolicy", p.riskPolicies()],
  ];
  for (const [rel, col] of flat) {
    for (const d of await store.list<Record<string, unknown>>(col)) put(`${rel}/${d.id}`, d);
  }
  const units = await store.list<Unit>(p.units());
  return {
    meta: {
      state,
      generatedAt: new Date().toISOString(),
      models: {
        generate: process.env.GEMINI_MODEL || "gemini-3.5-flash",
        generateLocation: process.env.GEMINI_LOCATION || "global",
        embed: process.env.EMBED_MODEL || "gemini-embedding-001",
        embedDimensions: 768,
        deidentifyTemplate: process.env.DLP_TEMPLATE || "answer-engine-phi",
        screenTemplate: process.env.MODEL_ARMOR_TEMPLATE || "answer-engine-default",
      },
      counts: {
        documents: Object.keys(docs).length,
        sources: sources.length,
        units: units.length,
        published: units.filter((u) => u.retrievable).length,
        retired: units.filter((u) => u.status === "retired").length,
      },
    },
    docs,
  };
}

async function write(file: SeedFile): Promise<void> {
  await fs.mkdir(OUT, { recursive: true });
  const target = path.join(OUT, `${file.meta.state}.json`);
  await fs.writeFile(target, `${JSON.stringify(file)}\n`, "utf8");
  log(`Wrote ${path.relative(ROOT, target)}: ${JSON.stringify(file.meta.counts)}`);
}

async function summary(title: string): Promise<void> {
  log(`\n${title}`);
  const units = await store.list<Unit>(p.units());
  const bySource = new Map<string, Unit[]>();
  for (const u of units) {
    const key = u.sourceRefs[0]?.sourceId ?? "none";
    bySource.set(key, [...(bySource.get(key) ?? []), u]);
  }
  for (const [source, list] of bySource) {
    const counts = new Map<string, number>();
    for (const u of list) {
      const k = `${u.language} ${u.type} ${u.status}${u.retrievable ? " live" : ""}`;
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    log(`  ${source}: ${[...counts].map(([k, n]) => `${n} ${k}`).join(", ")}`);
  }
}

/** The fake PHI line must be masked in the stored source text (spec 7.1). */
async function verifyPhi(): Promise<void> {
  const id = slugify("rx-pricing.md");
  const v = await store.get<SourceVersion>(p.sourceVersion(id, 1));
  if (!v) throw new Error("Rx source version is missing.");
  const leaks = ["Jane Doe", "H1234567890", "01/02/1960"].filter((s) => v.scrubbedText.includes(s));
  const line = v.scrubbedText.split("\n").find((l) => l.startsWith("Example:")) ?? "";
  log(`\nPHI check on the Rx source: findings ${JSON.stringify(v.phiFindings)}`);
  log(`  stored line: ${line}`);
  if (leaks.length) throw new Error(`PHI not masked: ${leaks.join(", ")}`);
  log("  name, member ID and date of birth are masked");
}

async function main(): Promise<void> {
  assertLive();
  // The scratch workspace is exempt from the per workspace daily AI cap.
  process.env.PRESENTER_WORKSPACE_IDS = [process.env.PRESENTER_WORKSPACE_IDS, wsId].filter(Boolean).join(",");
  log(`Scratch workspace ${wsId}`);
  try {
    await configure();

    const refill = await ingest("refill");
    const scripts = await ingest("scripts");
    await governAll(refill);
    await governAll(scripts);
    await governAll(await authorRiskUnits());
    await summary("Initial state");
    await write(await snapshot("initial"));

    const rx = await ingest("rx");
    await verifyPhi();
    log("\nMerges");
    const merges = await mergeFlagged(rx);
    for (const m of merges) log(`  ${m}`);
    await governAll(rx);
    await summary("Published state");
    log("\nScripted edits");
    for (const e of scriptedEdits) log(`  ${e}`);
    if (!scriptedEdits.length) log("  none");
    const rxUnits = await sourceUnits(slugify("rx-pricing.md"));
    if (!rxUnits.some((u) => u.type === "article" && u.language === "en" && u.retrievable)) {
      throw new Error("No published English Rx article.");
    }
    await write(await snapshot("published"));
  } finally {
    await store.deleteCollectionTree(workspacePath(wsId));
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? (e.stack ?? e.message) : e);
  process.exit(1);
});
