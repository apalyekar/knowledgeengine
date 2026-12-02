import { getMemoryStore } from "@/lib/db/memoryStore";
import { ws } from "@/lib/db/paths";
import { ADVOCATE_COPY, MEMBER_COPY } from "@/lib/copy/channels";
import { clearResponseTimeCache, currentResponseSeconds, medianResponseSeconds, RESPONSE_TIME_CACHE_MS } from "@/lib/obs/responseTime";

const at = (i: number) => new Date(Date.UTC(2026, 11, 1, 12, 0, i)).toISOString();
const t = (i: number, totalMs: number | undefined, reason?: string) => ({ createdAt: at(i), totalMs, ...(reason ? { reason } : {}) });

describe("medianResponseSeconds", () => {
  it("is hidden below three completed answers", () => {
    expect(medianResponseSeconds([])).toBeNull();
    expect(medianResponseSeconds([t(1, 9000), t(2, 11000)])).toBeNull();
    expect(medianResponseSeconds([t(1, 9000), t(2, 11000), t(3, 30000)])).toBe(11);
  });

  it("takes the median, rounded to whole seconds, of an even count", () => {
    expect(medianResponseSeconds([t(1, 10000), t(2, 11000), t(3, 12000), t(4, 40000)])).toBe(12);
    expect(medianResponseSeconds([t(1, 200), t(2, 300), t(3, 400)])).toBe(1);
  });

  it("leaves out failed answers and traces with no time", () => {
    expect(medianResponseSeconds([t(1, 9000), t(2, 50000, "error"), t(3, 1000, "ai_cap"), t(4, undefined), t(5, 11000)])).toBeNull();
    expect(medianResponseSeconds([t(1, 9000), t(2, 50000, "error"), t(3, 10000, "no_match"), t(5, 11000)])).toBe(10);
  });

  it("leaves out the seed's sample traces, which are not answers given right now", () => {
    const sample = (i: number) => ({ ...t(i, 7000), sample: true });
    expect(medianResponseSeconds([sample(1), sample(2), sample(3), sample(4), sample(5)])).toBeNull();
    expect(medianResponseSeconds([sample(1), t(2, 2000), t(3, 3000), t(4, 4000)])).toBe(3);
  });

  it("uses only the newest 20 answers", () => {
    const old = Array.from({ length: 20 }, (_, i) => t(i, 60000));
    const recent = Array.from({ length: 20 }, (_, i) => t(30 + i, 5000));
    expect(medianResponseSeconds([...recent, ...old].reverse())).toBe(5);
  });

  it("has calm copy with no dashes", () => {
    expect(ADVOCATE_COPY.responseTime(11)).toBe("Answers are taking about 11 seconds right now.");
    expect(MEMBER_COPY.responseTime(11)).toBe("Replies usually take about 11 seconds.");
    expect(MEMBER_COPY.responseTime(1)).toBe("Replies usually take about 1 second.");
  });
});

describe("currentResponseSeconds", () => {
  it("reads the workspace's recent traces and caches the figure for 30 seconds", async () => {
    process.env.STORE = "memory";
    clearResponseTimeCache();
    const store = getMemoryStore();
    const wsId = `w-response-${Date.now()}`;
    const now = Date.now();
    expect(await currentResponseSeconds(wsId, now)).toBeNull();
    for (let i = 0; i < 3; i++) await store.set(ws(wsId).trace(`tr${i}`), { ...t(i, 8000 + i * 1000), decision: "answered" });
    expect(await currentResponseSeconds(wsId, now + 1000)).toBeNull();
    expect(await currentResponseSeconds(wsId, now + RESPONSE_TIME_CACHE_MS + 1)).toBe(9);
  });
});
