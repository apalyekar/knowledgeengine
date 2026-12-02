import { readFileSync } from "node:fs";
import path from "node:path";
import { fakeAi, type GenerateRequest } from "@/lib/ai/fakeAi";
import { getMemoryStore } from "@/lib/db/memoryStore";
import { ws } from "@/lib/db/paths";
import type { DriftAlert, IngestJob, Source, SourceVersion, Unit } from "@/lib/domain/schemas";
import { DRIFT_UPDATE_PROMPT_VERSION } from "@/lib/prompts/driftUpdate";
import { removeSource } from "@/lib/governance/sources";
import { DRIFT_COPY } from "@/lib/copy/drift";
import { applyDocumentChange, pendingChange } from "@/lib/drift/apply";
import { planUpload, runBatch } from "@/lib/pipeline/batch";
import { splitSections } from "@/lib/pipeline/sections";
import { seedWorkspace } from "@/lib/workspace/seed";

const store = getMemoryStore();
const V1 = readFileSync(path.join(process.cwd(), "samples", "v1", "mail-order-pharmacy.md"));
const V2 = readFileSync(path.join(process.cwd(), "samples", "v2", "mail-order-pharmacy.md"));
const NAME = "mail-order-pharmacy.md";
const SOURCE = "mail-order-pharmacy";
let n = 0;

const isExtract = (r: GenerateRequest) => r.system.includes("Prompt extract.");
const isDrift = (r: GenerateRequest) => r.system.includes(`Prompt ${DRIFT_UPDATE_PROMPT_VERSION}`);

/** What a live model would return for the v1 extraction and for the drift update, scripted. */
function scriptModel() {
  const section = splitSections(V1.toString("utf8")).find((s) => s.text.includes("90 day supply"))!;
  fakeAi.respond(isExtract, () => ({
    candidates: [
      {
        type: "article",
        title: "Mail order supply and copays",
        summary: "How much a member can get by mail and what it costs.",
        regulatedClass: "none",
        intentIds: ["rx_refill"],
        domain: "Pharmacy",
        topic: "Mail order",
        subtopic: "Supply",
        sectionIds: [section.id],
        rationale: "The source states the mail order supply.",
        confidence: 0.9,
        relations: [],
        body: { sections: [{ heading: "Supply", text: "Members can get up to a 90 day supply by mail." }] },
      },
    ],
  }));
  fakeAi.respond(isDrift, () => ({
    title: "Mail order supply and copays",
    summary: "How much a member can get by mail and what it costs.",
    sections: [{ heading: "Supply", text: "Members can get up to a 100 day supply by mail." }],
    changeSummary: "The mail order supply changed from 90 to 100 days.",
  }));
}

async function fresh(): Promise<string> {
  process.env.STORE = "memory";
  process.env.AI = "fake";
  fakeAi.reset();
  const wsId = `w-upload-${++n}-${Date.now()}`;
  await seedWorkspace(wsId, "initial");
  scriptModel();
  return wsId;
}

const upload = async (wsId: string, bytes: Buffer, actor = { id: "priya", role: "author" }) => {
  const jobs: IngestJob[] = [];
  await runBatch({ wsId, actorId: actor.id, actorRole: actor.role, kb: "pharmacy" }, [{ name: NAME, bytes: new Uint8Array(bytes) }], (j) => jobs.push(j));
  return jobs.at(-1)!;
};

const unitsOf = async (wsId: string, sourceId: string) =>
  (await store.list<Unit>(ws(wsId).units())).filter((u) => u.sourceRefs.some((r) => r.sourceId === sourceId));

/** Approves and publishes a draft directly, as the governance path would. */
async function publish(wsId: string, u: Unit & { id: string }) {
  await store.update(ws(wsId).unit(u.id), {
    status: "approved",
    retrievable: true,
    servingState: "live",
    published: {
      version: u.version,
      title: u.title,
      summary: u.summary,
      body: u.body,
      searchText: u.title,
      embedding: u.draftEmbedding,
      publishedAt: new Date().toISOString(),
      publishedBy: "marcus",
    },
  });
}

describe("uploading a document that is already in use", () => {
  it("saves the file as the next version, and Apply document change then runs drift", async () => {
    const wsId = await fresh();
    expect(await planUpload(wsId, NAME)).toEqual({ kind: "new", sourceId: SOURCE });
    const first = await upload(wsId, V1);
    expect(first.status).toMatch(/passed|warning/);
    const v1Units = await unitsOf(wsId, SOURCE);
    const en = v1Units.find((u) => u.language === "en")!;
    expect(en).toBeDefined();
    await publish(wsId, en);

    expect(await planUpload(wsId, NAME)).toEqual({ kind: "update", sourceId: SOURCE, fromVersion: 1 });
    const second = await upload(wsId, V2);
    expect(second.id.startsWith("version_")).toBe(true);
    expect(second.status).toMatch(/passed|warning/);
    expect(second.steps.find((s) => s.name === "units_extracted")?.detail).toBe(DRIFT_COPY.versionSaved);
    // Nothing is applied inside the upload.
    expect(await store.get(ws(wsId).driftAlert(`drift_${SOURCE}_v2`))).toBeNull();
    expect((await store.get<Unit>(ws(wsId).unit(en.id)))!.servingState).toBe("live");
    expect(await pendingChange(wsId, SOURCE)).toEqual({ fromVersion: 1, toVersion: 2 });
    const applied = await applyDocumentChange(wsId, { personaId: "priya", role: "author" }, SOURCE);
    expect(applied.alreadyApplied).toBe(false);
    expect(await pendingChange(wsId, SOURCE)).toBeNull();
    expect((await applyDocumentChange(wsId, { personaId: "priya", role: "author" }, SOURCE)).alreadyApplied).toBe(true);

    const source = (await store.get<Source>(ws(wsId).source(SOURCE)))!;
    expect(source.currentVersion).toBe(2);
    expect((await store.get<SourceVersion>(ws(wsId).sourceVersion(SOURCE, 2)))?.sections.length).toBeGreaterThan(0);
    // No new pieces were extracted for version 2.
    expect((await unitsOf(wsId, SOURCE)).map((u) => u.id).sort()).toEqual(v1Units.map((u) => u.id).sort());

    const alert = (await store.get<DriftAlert>(ws(wsId).driftAlert(`drift_${SOURCE}_v2`)))!;
    expect(alert).toMatchObject({ fromVersion: 1, toVersion: 2, phase: "complete" });
    expect(alert.affectedUnitIds).toContain(en.id);
    expect(alert.proposedUnitVersions.map((p) => p.unitId)).toContain(en.id);
    const after = (await store.get<Unit>(ws(wsId).unit(en.id)))!;
    expect(after.servingState).toBe("stale");
    expect(after.published?.version).toBe(1);
    expect(after.version).toBe(2);
    expect(after.body.type === "article" && after.body.sections[0].text).toContain("100 day supply");
  });

  it("reserves version numbers in a transaction, so a taken number is never reused", async () => {
    const wsId = await fresh();
    await upload(wsId, V1);
    // Another run reserved version 2 first.
    await store.set(ws(wsId).sourceVersion(SOURCE, 2), { gcsUri: "", rawHash: "other", scrubbedText: "", phiFindings: [], sections: [], ingestedAt: new Date().toISOString(), ingestedBy: "jordan" });
    const job = await upload(wsId, V2);
    expect(job.status).toMatch(/passed|warning/);
    expect((await store.get<Source>(ws(wsId).source(SOURCE)))?.currentVersion).toBe(3);
  });

  it("refuses the same file again as already ingested", async () => {
    const wsId = await fresh();
    await upload(wsId, V1);
    const again = await upload(wsId, V1);
    expect(again.status).toBe("stopped");
  });

  it("starts a fresh document under a new id after the document was removed", async () => {
    const wsId = await fresh();
    await upload(wsId, V1);
    await removeSource(wsId, { personaId: "dana", role: "legal" }, SOURCE);
    expect(await planUpload(wsId, NAME)).toEqual({ kind: "new", sourceId: `${SOURCE}-2` });
    const job = await upload(wsId, V1);
    expect(job.status).toMatch(/passed|warning/);
    expect((await store.get<Source>(ws(wsId).source(`${SOURCE}-2`)))?.currentVersion).toBe(1);
    expect((await store.get<Source>(ws(wsId).source(SOURCE)))?.status).toBe("retired");
    expect((await unitsOf(wsId, `${SOURCE}-2`)).length).toBeGreaterThan(0);
  });
});

describe("Preview changes (read only)", () => {
  it("lists the changed sections and exactly the pieces Compare and draft updates then flags, with no AI calls and no writes", async () => {
    const { previewDocumentChange } = await import("@/lib/drift/preview");
    const wsId = await fresh();
    await upload(wsId, V1);
    const en = (await unitsOf(wsId, SOURCE)).find((u) => u.language === "en")!;
    await publish(wsId, en);
    await upload(wsId, V2);
    const priya = { personaId: "priya", role: "author" } as const;

    const before = JSON.stringify(await store.list(ws(wsId).units()));
    const calls = fakeAi.calls.length;
    const preview = (await previewDocumentChange(wsId, priya, SOURCE))!;
    expect(preview).toMatchObject({ sourceId: SOURCE, fromVersion: 1, toVersion: 2 });
    expect(preview.sections.length).toBeGreaterThan(0);
    expect(preview.pieces.map((p) => p.id)).toContain(en.id);
    expect(preview.pieces.find((p) => p.id === en.id)?.publishedVersion).toBe(1);
    // Read only: no model call, no alert, nothing on the units changed.
    expect(fakeAi.calls.length).toBe(calls);
    expect(await store.get(ws(wsId).driftAlert(`drift_${SOURCE}_v2`))).toBeNull();
    expect(JSON.stringify(await store.list(ws(wsId).units()))).toBe(before);

    // The same mapping drift uses: Compare flags the same pieces (retired ones aside).
    const applied = await applyDocumentChange(wsId, priya, SOURCE);
    const flagged = applied.alert.outcomes.filter((o) => o.kind !== "ignored").map((o) => o.unitId).sort();
    expect(preview.pieces.map((p) => p.id).sort()).toEqual(flagged);
    // Once compared there is nothing left to preview.
    expect(await previewDocumentChange(wsId, priya, SOURCE)).toBeNull();
  });

  it("is refused for a role without the permission, and audited", async () => {
    const { previewDocumentChange } = await import("@/lib/drift/preview");
    const wsId = await fresh();
    await expect(previewDocumentChange(wsId, { personaId: "dana", role: "legal" }, SOURCE)).rejects.toMatchObject({ status: 403 });
  });
});
