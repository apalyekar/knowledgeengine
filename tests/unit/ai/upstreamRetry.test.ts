import { UpstreamError } from "@/lib/ai/errors";
import { z } from "zod";
import { remainingMs, withDeadline } from "@/lib/ai/deadline";
import { VertexAi, callUpstream, type Transport } from "@/lib/ai/vertexAi";
import { getMemoryStore } from "@/lib/db/memoryStore";
import { usagePath } from "@/lib/db/paths";
import { dayKey } from "@/lib/workspace/usage";

function transport(responses: (number | "ok")[]): Transport & { calls: number } {
  const t = {
    calls: 0,
    async post() {
      const r = responses[t.calls++];
      if (r === "ok") return { ok: true };
      throw Object.assign(new Error("http"), { response: { status: r } });
    },
  };
  return t;
}

describe("callUpstream retries", () => {
  it("retries a rate limit or transient server error, then succeeds", async () => {
    const t = transport([429, 503, "ok"]);
    await expect(callUpstream(t, "u", {}, 1000, [1, 1])).resolves.toEqual({ ok: true });
    expect(t.calls).toBe(3);
  });

  it("gives up after the retries with a sanitised error", async () => {
    const t = transport([429, 429, 429]);
    await expect(callUpstream(t, "u", {}, 1000, [1, 1])).rejects.toMatchObject({ name: "UpstreamError", status: 429 });
    expect(t.calls).toBe(3);
  });

  it("does not retry a client error or a timeout", async () => {
    const bad = transport([400, "ok"]);
    await expect(callUpstream(bad, "u", {}, 1000, [1, 1])).rejects.toBeInstanceOf(UpstreamError);
    expect(bad.calls).toBe(1);
    const slow: Transport & { calls: number } = { calls: 0, post: () => { slow.calls++; return new Promise(() => {}); } };
    await expect(callUpstream(slow, "u", {}, 20, [1, 1])).rejects.toMatchObject({ code: "TIMEOUT" });
    expect(slow.calls).toBe(1);
  });
});

describe("answer deadline", () => {
  it("cuts an attempt's timeout to the time left in the deadline", async () => {
    const slow: Transport & { calls: number } = { calls: 0, post: () => { slow.calls++; return new Promise(() => {}); } };
    const t0 = Date.now();
    await expect(withDeadline(1700, () => callUpstream(slow, "u", {}, 30_000, [1, 1]))).rejects.toMatchObject({ code: "TIMEOUT" });
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(slow.calls).toBe(1);
  });

  it("skips a retry that would not fit in the time left, and starts nothing when too little is left", async () => {
    const t = transport([429, 429, 429]);
    await expect(withDeadline(1600, () => callUpstream(t, "u", {}, 30_000, [800, 2000]))).rejects.toMatchObject({ status: 429 });
    expect(t.calls).toBe(1);
    const none = transport(["ok"]);
    await expect(withDeadline(100, () => callUpstream(none, "u", {}, 30_000, [1, 1]))).rejects.toMatchObject({ code: "DEADLINE" });
    expect(none.calls).toBe(0);
  });

  it("keeps the sooner of two nested deadlines, shared by calls running side by side", async () => {
    await withDeadline(10_000, async () => {
      await withDeadline(60_000, async () => {
        expect(remainingMs()).toBeLessThanOrEqual(10_000);
      });
      const [a, b] = await Promise.all([Promise.resolve(remainingMs()), Promise.resolve(remainingMs())]);
      expect(a).toBeLessThanOrEqual(10_000);
      expect(b).toBeLessThanOrEqual(10_000);
    });
    expect(remainingMs()).toBe(Number.POSITIVE_INFINITY);
  });
});

describe("usage on retries", () => {
  it("charges one AI call for a generate request that succeeded on a retry", async () => {
    vi.stubEnv("STORE", "memory");
    const wsId = `w-retry-${Date.now()}`;
    let calls = 0;
    const transportOk: Transport = {
      async post() {
        calls += 1;
        if (calls === 1) throw Object.assign(new Error("http"), { response: { status: 429 } });
        return { candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify({ ok: true }) }] } }], usageMetadata: {} };
      },
    };
    const ai = new VertexAi({ transport: transportOk, project: "p", retryDelays: [1, 1] });
    const r = await ai.generate({ system: "s", user: "u", schema: z.object({ ok: z.boolean() }), wsId });
    expect(r.data.ok).toBe(true);
    expect(calls).toBe(2);
    const usage = await getMemoryStore().get<{ calls: number }>(usagePath(`${dayKey()}_${wsId}`));
    expect(usage?.calls).toBe(1);
    vi.unstubAllEnvs();
  });
});
