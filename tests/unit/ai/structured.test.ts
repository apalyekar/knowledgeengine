import { z } from "zod";
import { getStore } from "@/lib/db/store";
import { dayKey } from "@/lib/workspace/usage";
import { UpstreamError, getAi } from "@/lib/ai/ai";
import { AiCapError } from "@/lib/workspace/usage";
import { VertexAi, type Json, type Transport } from "@/lib/ai/vertexAi";
import { fakeAi } from "@/lib/ai/fakeAi";

const schema = z.object({ answer: z.string(), n: z.number() });

function candidate(text: string) {
  return {
    candidates: [{ content: { parts: [{ text }] } }],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
  };
}

function transportOf(responses: unknown[]): Transport & { calls: { url: string; body: Json }[] } {
  const calls: { url: string; body: Json }[] = [];
  return {
    calls,
    async post(url, body) {
      calls.push({ url, body });
      const next = responses.shift();
      if (next instanceof Error) throw next;
      return next;
    },
  };
}

async function calls(wsId: string): Promise<number> {
  const doc = await getStore().get<{ calls: number }>(`usage/${dayKey()}_${wsId}`);
  return doc?.calls ?? 0;
}

beforeEach(() => {
  process.env.STORE = "memory";
  delete process.env.GROUNDING_ES;
  // fresh memory store state per test via unique workspace ids
});

describe("VertexAi.generate", () => {
  it("returns validated data and token counts, using the global location", async () => {
    const t = transportOf([candidate('{"answer":"hi","n":2}')]);
    const ai = new VertexAi({ transport: t, project: "p" });
    const r = await ai.generate({ system: "s", user: "u", schema, wsId: "g1" });
    expect(r.data).toEqual({ answer: "hi", n: 2 });
    expect(r.tokensIn).toBe(10);
    expect(r.tokensOut).toBe(5);
    expect(r.model).toBe("gemini-3.5-flash");
    expect(t.calls[0].url).toContain("https://aiplatform.googleapis.com/v1/projects/p/locations/global/");
    expect(t.calls[0].body.generationConfig.responseMimeType).toBe("application/json");
    expect(t.calls[0].body.generationConfig.temperature).toBe(0.2);
    expect(t.calls[0].body.generationConfig.responseSchema.$schema).toBeUndefined();
    expect(await calls("g1")).toBe(1);
  });

  it("retries once with the validation error appended, then succeeds", async () => {
    const t = transportOf([candidate("not json"), candidate('{"answer":"ok","n":1}')]);
    const ai = new VertexAi({ transport: t, project: "p" });
    const r = await ai.generate({ system: "s", user: "u", schema, wsId: "g2" });
    expect(r.data.answer).toBe("ok");
    expect(t.calls).toHaveLength(2);
    const retryText = JSON.stringify(t.calls[1].body.contents);
    expect(retryText).toContain("not valid");
    expect(await calls("g2")).toBe(2);
  });

  it("throws UpstreamError after a second invalid response", async () => {
    const t = transportOf([candidate('{"answer":1}'), candidate("{}")]);
    const ai = new VertexAi({ transport: t, project: "p" });
    await expect(ai.generate({ system: "s", user: "u", schema, wsId: "g3" })).rejects.toBeInstanceOf(UpstreamError);
    expect(t.calls).toHaveLength(2);
  });

  it("maps transport failures to UpstreamError without retrying", async () => {
    const t = transportOf([new Error("boom")]);
    const ai = new VertexAi({ transport: t, project: "p" });
    await expect(ai.generate({ system: "s", user: "u", schema, wsId: "g4" })).rejects.toBeInstanceOf(UpstreamError);
    expect(t.calls).toHaveLength(1);
  });
});

describe("VertexAi.embed", () => {
  it("returns 768 dimension vectors and charges one call per text", async () => {
    const t = transportOf([
      { predictions: [{ embeddings: { values: new Array(768).fill(0.1) } }] },
      { predictions: [{ embeddings: { values: new Array(768).fill(0.2) } }] },
    ]);
    const ai = new VertexAi({ transport: t, project: "p" });
    const v = await ai.embed(["a", "b"], "e1");
    expect(v).toHaveLength(2);
    expect(v[0]).toHaveLength(768);
    expect(t.calls[0].url).toContain("us-central1-aiplatform.googleapis.com");
    expect(t.calls[0].body.parameters.outputDimensionality).toBe(768);
    expect(await calls("e1")).toBe(2);
  });

  it("throws UpstreamError when a vector has the wrong length", async () => {
    const t = transportOf([{ predictions: [{ embeddings: { values: [1, 2, 3] } }] }]);
    const ai = new VertexAi({ transport: t, project: "p" });
    await expect(ai.embed(["a"], "e2")).rejects.toBeInstanceOf(UpstreamError);
  });
});

describe("VertexAi.rank", () => {
  it("returns scored ids from the ranking API", async () => {
    const t = transportOf([{ records: [{ id: "b", score: 0.9 }, { id: "a", score: 0.1 }] }]);
    const ai = new VertexAi({ transport: t, project: "p" });
    const r = await ai.rank("q", [{ id: "a", title: "A", content: "x" }, { id: "b", title: "B", content: "y" }], "r1");
    expect(r).toEqual([{ id: "b", score: 0.9 }, { id: "a", score: 0.1 }]);
    expect(t.calls[0].url).toContain("rankingConfigs/default_ranking_config:rank");
    expect(t.calls[0].body.model).toBe("semantic-ranker-default-004");
    expect(await calls("r1")).toBe(1);
  });
});

describe("VertexAi.checkGrounding", () => {
  const facts = [{ id: "f1", text: "Refills take two days." }];

  it("uses the grounding API for English", async () => {
    const t = transportOf([{ supportScore: 0.8, claims: [{ claimText: "x", citationIndices: [] }] }]);
    const ai = new VertexAi({ transport: t, project: "p" });
    const r = await ai.checkGrounding("Refills take two days.", facts, "en", "c1");
    expect(r.checker).toBe("check_grounding_api");
    expect(r.score).toBe(0.8);
    expect(r.unsupportedClaims).toEqual(["x"]);
    expect(t.calls[0].url).toContain("groundingConfigs/default_grounding_config:check");
  });

  it("uses the API for Spanish by default", async () => {
    const t = transportOf([{ supportScore: 0.9, claims: [] }]);
    const ai = new VertexAi({ transport: t, project: "p" });
    const r = await ai.checkGrounding("Dos dias.", facts, "es", "c2");
    expect(r.checker).toBe("check_grounding_api");
  });

  it("uses the Gemini judge for Spanish when GROUNDING_ES=judge", async () => {
    process.env.GROUNDING_ES = "judge";
    const t = transportOf([candidate('{"score":0.5,"unsupportedClaims":["afirmacion"]}')]);
    const ai = new VertexAi({ transport: t, project: "p" });
    const r = await ai.checkGrounding("Texto.", facts, "es", "c3");
    expect(r).toEqual({ score: 0.5, checker: "gemini_judge", unsupportedClaims: ["afirmacion"] });
    expect(t.calls[0].url).toContain("generateContent");
    expect(await calls("c3")).toBe(1);
  });
});

describe("fakes", () => {
  it("getAi returns the fake when AI=fake", () => {
    process.env.AI = "fake";
    expect(getAi()).toBe(fakeAi);
    delete process.env.AI;
  });

  it("fake generate uses responders and a schema valid default", async () => {
    fakeAi.reset();
    const d = await fakeAi.generate({ system: "s", user: "u", schema, wsId: "f1" });
    expect(d.data).toEqual({ answer: "", n: 0 });
    fakeAi.respond("magic", () => ({ answer: "yes", n: 7 }));
    const r = await fakeAi.generate({ system: "s", user: "magic word", schema, wsId: "f1" });
    expect(r.data).toEqual({ answer: "yes", n: 7 });
    fakeAi.reset();
  });

  it("fake embeddings are 768 unit vectors, closer when words are shared", async () => {
    const [a, b, c] = await fakeAi.embed(["refill prescription online", "refill prescription pharmacy", "dental cleaning"], "f2");
    expect(a).toHaveLength(768);
    expect(Math.hypot(...a)).toBeCloseTo(1, 5);
    const dot = (x: number[], y: number[]) => x.reduce((s, v, i) => s + v * y[i], 0);
    expect(dot(a, b)).toBeGreaterThan(dot(a, c));
    expect(await fakeAi.embed(["refill prescription online"], "f2")).toEqual([a]);
  });

  it("fake rank orders by token overlap", async () => {
    const r = await fakeAi.rank(
      "refill prescription",
      [
        { id: "d", title: "Dental", content: "cleanings covered" },
        { id: "r", title: "Refill", content: "refill a prescription online" },
      ],
      "f3",
    );
    expect(r[0].id).toBe("r");
  });
});

describe("hardening", () => {
  afterEach(() => {
    delete process.env.AI_CALLS_PER_WORKSPACE_DAY;
  });

  it("maps a hung endpoint to UpstreamError via the timeout", async () => {
    const hung: Transport = { post: () => new Promise(() => {}) };
    const ai = new VertexAi({ transport: hung, project: "p", timeoutMs: 20 });
    const err = await ai.generate({ system: "s", user: "u", schema, wsId: "h1" }).catch((e) => e);
    expect(err).toBeInstanceOf(UpstreamError);
    expect(err.code).toBe("TIMEOUT");
  });

  it("maps non 2xx errors to UpstreamError and keeps no token or body", async () => {
    const raw = Object.assign(new Error("Bearer ya29.SECRET body user text"), {
      code: "ERR_BAD_REQUEST",
      response: { status: 403, data: { secret: "user document text" } },
      config: { headers: { Authorization: "Bearer ya29.SECRET" }, data: "user document text" },
    });
    const ai = new VertexAi({ transport: transportOf([raw]), project: "p" });
    const err = await ai.rank("q", [{ id: "a", title: "A", content: "x" }], "h2").catch((e) => e);
    expect(err).toBeInstanceOf(UpstreamError);
    expect(err.status).toBe(403);
    expect(err.code).toBe("ERR_BAD_REQUEST");
    expect(err.cause).toBeUndefined();
    expect(JSON.stringify(err) + err.message + err.stack).not.toMatch(/SECRET|user document text|Bearer/);
  });

  it("lets AiCapError propagate unwrapped and makes no request", async () => {
    process.env.AI_CALLS_PER_WORKSPACE_DAY = "1";
    const t = transportOf([{ records: [{ id: "a", score: 1 }] }, { records: [{ id: "a", score: 1 }] }]);
    const ai = new VertexAi({ transport: t, project: "p" });
    const recs = [{ id: "a", title: "A", content: "x" }];
    await ai.rank("q", recs, "h3");
    await expect(ai.rank("q", recs, "h3")).rejects.toBeInstanceOf(AiCapError);
    expect(t.calls).toHaveLength(1);
  });

  it("does not retry a safety block and says so clearly", async () => {
    const t = transportOf([{ candidates: [{ finishReason: "SAFETY" }] }]);
    const ai = new VertexAi({ transport: t, project: "p" });
    const err = await ai.generate({ system: "s", user: "u", schema, wsId: "h4" }).catch((e) => e);
    expect(err).toBeInstanceOf(UpstreamError);
    expect(err.message).toContain("SAFETY");
    expect(t.calls).toHaveLength(1);
  });

  it("reports MAX_TOKENS without retrying", async () => {
    const t = transportOf([{ candidates: [{ finishReason: "MAX_TOKENS", content: { parts: [{ text: "{" }] } }] }]);
    const ai = new VertexAi({ transport: t, project: "p" });
    const err = await ai.generate({ system: "s", user: "u", schema, wsId: "h5" }).catch((e) => e);
    expect(err.message).toContain("MAX_TOKENS");
    expect(t.calls).toHaveLength(1);
  });

  it("throws when rank omits records", async () => {
    const t = transportOf([{ records: [{ id: "a", score: 1 }] }]);
    const ai = new VertexAi({ transport: t, project: "p" });
    await expect(
      ai.rank("q", [{ id: "a", title: "A", content: "x" }, { id: "b", title: "B", content: "y" }], "h6"),
    ).rejects.toBeInstanceOf(UpstreamError);
  });

  it("skips charging and requests on empty inputs", async () => {
    const t = transportOf([]);
    const ai = new VertexAi({ transport: t, project: "p" });
    expect(await ai.embed([], "h7")).toEqual([]);
    expect(await ai.rank("q", [], "h7")).toEqual([]);
    expect(t.calls).toHaveLength(0);
    expect(await calls("h7")).toBe(0);
  });
});

describe("responseSchemaFor", () => {
  it("rewrites oneOf to anyOf and const to enum, which Vertex accepts", async () => {
    const { responseSchemaFor } = await import("@/lib/ai/vertexAi");
    const s = z.discriminatedUnion("type", [
      z.object({ type: z.literal("a"), x: z.string() }),
      z.object({ type: z.literal("b"), y: z.number() }),
    ]);
    const out = JSON.stringify(responseSchemaFor(s));
    expect(out).not.toContain("oneOf");
    expect(out).not.toContain("const");
    expect(out).toContain('"anyOf"');
    expect(out).toContain('"enum":["a"]');
  });
});
