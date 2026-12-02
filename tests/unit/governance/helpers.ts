import { fakeAi } from "@/lib/ai/fakeAi";
import { getMemoryStore } from "@/lib/db/memoryStore";
import { ws } from "@/lib/db/paths";
import { checkRunId } from "@/lib/checks";
import type { AuditEvent, CheckRun, Source, Unit } from "@/lib/domain/schemas";
import type { Actor } from "@/lib/governance/common";

export const store = getMemoryStore();
const DIM = 768;
const FUTURE = "2099-01-01T00:00:00.000Z";
let n = 0;
let axis = 0;

export const ACTORS = {
  priya: { personaId: "priya", role: "author" },
  marcus: { personaId: "marcus", role: "reviewer" },
  dana: { personaId: "dana", role: "legal" },
  lena: { personaId: "lena", role: "clinical" },
  sam: { personaId: "sam", role: "advocate" },
} as const satisfies Record<string, Actor>;

/** A unit vector on its own axis, so no two test units look alike to the duplicate check. */
function ownAxis(): number[] {
  const v = new Array<number>(DIM).fill(0);
  v[axis++ % DIM] = 1;
  return v;
}

export function unit(over: Partial<Unit> = {}): Unit {
  return {
    type: "article",
    kb: "pharmacy",
    language: "en",
    variantGroupId: `g-${++n}`,
    title: "Prescription copays",
    summary: "How copays work.",
    body: { type: "article", sections: [{ heading: "Copays", text: "Tier 1 costs $10." }] },
    regulatedClass: "none",
    intentIds: ["rx_pricing"],
    domain: "pharmacy",
    topic: "pricing",
    subtopic: "copay",
    ownerId: "priya",
    version: 1,
    status: "draft",
    contentHash: "h",
    draftEmbedding: ownAxis(),
    published: null,
    retrievable: false,
    servingState: null,
    sourceRefs: [{ sourceId: "src1", sourceVersion: 1, sectionId: "s1", sectionHash: "x" }],
    reviewBy: FUTURE,
    expiresAt: null,
    canonicalOf: null,
    translationOf: null,
    embeddingModel: "fake",
    origin: "ai_extracted",
    aiRationale: "r",
    aiConfidence: 0.9,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...over,
  };
}

export const script = (lines: string[], over: Partial<Unit> = {}): Unit =>
  unit({
    type: "script",
    regulatedClass: "legal",
    title: "Pricing disclaimer",
    body: {
      type: "script",
      usage: "disclaimer",
      lines: lines.map((text, i) => ({ id: `l${i}`, text, verbatim: true as const, label: "Verbatim (Legal)" as const })),
      approvedTextHash: "",
    },
    ...over,
  });

export const source = (over: Partial<Source> = {}): Source => ({
  title: "Source",
  kb: "pharmacy",
  ownerId: "priya",
  sourceOfRecord: { system: "Upload", reference: "SOP-1" },
  currentVersion: 1,
  status: "ready",
  diagnosis: { docType: "x", quality: "good", issues: [], language: "en" },
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...over,
});

let w = 0;
/** A fresh workspace with one source of record and the given units. */
export async function setup(units: Record<string, Unit> = {}): Promise<string> {
  process.env.STORE = "memory";
  process.env.AI = "fake";
  fakeAi.reset();
  const wsId = `w-gov-${++w}-${Date.now()}`;
  await store.set(ws(wsId).source("src1"), source());
  for (const [id, u] of Object.entries(units)) await store.set(ws(wsId).unit(id), u);
  return wsId;
}

export const getUnit = async (wsId: string, id: string) => (await store.get<Unit>(ws(wsId).unit(id)))!;
export const auditLog = (wsId: string) => store.list<AuditEvent>(ws(wsId).audit());

/** Awaits a promise expected to reject with an HttpError and returns it. */
export async function httpError(p: Promise<unknown>): Promise<{ status: number; message: string }> {
  try {
    await p;
  } catch (e) {
    return e as { status: number; message: string };
  }
  throw new Error("Expected the call to fail");
}

/** Saves a check run for the unit's current version whose duplicates result names `otherId`. */
export async function flag(
  wsId: string,
  unitId: string,
  otherId: string,
  difference: "wording_only" | "conflicting_facts" = "wording_only",
): Promise<void> {
  const u = await getUnit(wsId, unitId);
  const evidence = JSON.stringify({
    otherUnitId: otherId,
    cosine: 0.9,
    kind: "near_duplicate",
    difference,
    diff: { a: "a", b: "b" },
  });
  const run: CheckRun = {
    targetType: "unit",
    targetId: unitId,
    version: u.version,
    results: [{ check: "duplicates", status: "warn", detail: "Close.", evidence }],
    ranAt: new Date().toISOString(),
  };
  await store.set(ws(wsId).check(checkRunId(unitId, u.version)), run);
}
