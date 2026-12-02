import { getMemoryStore } from "@/lib/db/memoryStore";
import { fakeAi } from "@/lib/ai/fakeAi";
import { AiCapError } from "@/lib/workspace/usage";
import type { IngestJob } from "@/lib/domain/schemas";
import { INGEST_COPY } from "@/lib/copy/ingest";
import { runBatch, MAX_FILES } from "@/lib/pipeline/batch";
import { ndjsonResponse } from "@/lib/api/routeGuards";

const enc = (s: string) => new TextEncoder().encode(s);
const base = { wsId: "w-batch", actorId: "dana", actorRole: "author", kb: "pharmacy" as const };

beforeEach(() => {
  process.env.STORE = "memory";
  process.env.AI = "fake";
  fakeAi.reset();
  getMemoryStore();
});

describe("runBatch", () => {
  it("runs files one at a time, one job per file, and lists files past the tenth", async () => {
    const files = Array.from({ length: MAX_FILES + 2 }, (_, i) => ({ name: `f${i}.md`, bytes: enc(`# Doc ${i}\n\nBody ${i}.`) }));
    const done = new Map<string, IngestJob>();
    await runBatch({ ...base, wsId: "w-batch-1" }, files, (j) => done.set(j.id, j));
    const jobs = [...done.values()];
    expect(jobs).toHaveLength(MAX_FILES + 2);
    expect(jobs.filter((j) => j.status === "warning")).toHaveLength(MAX_FILES);
    expect(jobs.filter((j) => j.steps[0].detail === INGEST_COPY.tooManyFiles)).toHaveLength(2);
  });

  it("waits the remaining files when the daily limit is reached", async () => {
    fakeAi.respond(/diagnose\.v2/, () => {
      throw new AiCapError("workspace", 600);
    });
    const files = [1, 2, 3].map((i) => ({ name: `c${i}.md`, bytes: enc(`# Cap ${i}\n\nBody ${i}.`) }));
    const done = new Map<string, IngestJob>();
    await runBatch({ ...base, wsId: "w-batch-2" }, files, (j) => done.set(j.id, j));
    const jobs = [...done.values()];
    expect(jobs).toHaveLength(3);
    expect(jobs.every((j) => j.status === "pending")).toBe(true);
    expect(jobs.filter((j) => j.steps[0].detail === INGEST_COPY.paused)).toHaveLength(2);
  });
});

describe("ndjsonResponse", () => {
  it("streams one JSON object per line with the ndjson content type", async () => {
    const res = ndjsonResponse(async (emit) => {
      emit({ n: 1 });
      emit({ n: 2 });
    });
    expect(res.headers.get("content-type")).toContain("application/x-ndjson");
    const text = await res.text();
    expect(text.trim().split("\n").map((l) => JSON.parse(l))).toEqual([{ n: 1 }, { n: 2 }]);
  });

  it("writes an error line when the work fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = ndjsonResponse(async () => {
      throw new Error("boom");
    });
    expect(JSON.parse((await res.text()).trim())).toEqual({ error: INGEST_COPY.failed });
  });
});
