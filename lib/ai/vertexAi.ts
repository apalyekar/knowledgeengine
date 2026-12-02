import { z, type ZodType } from "zod";
import { GoogleAuth } from "google-auth-library";
import { chargeAi } from "@/lib/workspace/usage";
import { EMBED_DIM } from "./constants";
import { remainingMs } from "./deadline";
import { UpstreamError, describeError, toUpstreamError } from "./errors";
import type { Ai } from "./ai";

/** Untyped JSON from a Google Cloud REST endpoint; each caller validates the fields it reads. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = any;

/** JSON POST to a Google Cloud REST endpoint. Injected in tests. */
export interface Transport {
  post(url: string, body: unknown, timeoutMs?: number): Promise<Json>;
}

export const DEFAULT_TIMEOUT_MS = 30_000;
export const GENERATE_TIMEOUT_MS = 60_000;

/** HTTP statuses worth one more try: rate limited (Vertex answers 429 when a burst of calls exceeds quota) or a transient server error. */
const TRANSIENT_STATUSES = new Set([429, 500, 502, 503, 504]);
/** Waits before each retry, with up to 50 percent random jitter added. Timeouts are never retried. */
export const RETRY_DELAYS_MS = [800, 2000];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** An attempt needs at least this much of the answer's time budget left; otherwise it is not started. */
export const MIN_ATTEMPT_MS = 1500;

/**
 * Calls the transport with a hard timeout per attempt and returns only sanitised errors (never tokens or
 * bodies). A rate limit or transient server error is retried after a short wait, twice at most (decision log:
 * transient upstream retries; the cause of the QA 503s was Vertex returning 429 during bursts). Inside an
 * answer's deadline (lib/ai/deadline.ts) each attempt's timeout is cut to the time left, and a retry whose wait
 * plus a minimal attempt does not fit is skipped, so retries never run past the budget.
 */
export async function callUpstream(
  transport: Transport,
  url: string,
  body: unknown,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
  delays: readonly number[] = RETRY_DELAYS_MS,
): Promise<Json> {
  for (let attempt = 0; ; attempt++) {
    const left = remainingMs();
    if (left < MIN_ATTEMPT_MS) throw new UpstreamError("The answer ran out of time.", { code: "DEADLINE" });
    try {
      return await callOnce(transport, url, body, Math.min(timeoutMs, left));
    } catch (e) {
      const err = e as UpstreamError;
      if (attempt >= delays.length || err.status === undefined || !TRANSIENT_STATUSES.has(err.status)) throw err;
      const wait = delays[attempt] * (1 + Math.random() * 0.5);
      if (remainingMs() < wait + MIN_ATTEMPT_MS) throw err;
      await sleep(wait);
    }
  }
}

async function callOnce(transport: Transport, url: string, body: unknown, timeoutMs: number): Promise<Json> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new UpstreamError("Upstream request timed out.", { code: "TIMEOUT" })), timeoutMs);
  });
  try {
    return await Promise.race([transport.post(url, body, timeoutMs), timeout]);
  } catch (e) {
    throw toUpstreamError(e);
  } finally {
    clearTimeout(timer);
  }
}

export function adcTransport(project: string): Transport {
  const auth = new GoogleAuth({ scopes: ["https://www.googleapis.com/auth/cloud-platform"] });
  return {
    async post(url, body, timeoutMs = DEFAULT_TIMEOUT_MS) {
      const client = await auth.getClient();
      const res = await client.request<unknown>({
        url,
        method: "POST",
        data: body,
        timeout: timeoutMs,
        headers: { "x-goog-user-project": project },
      });
      return res.data;
    },
  };
}

export function projectId(): string {
  const p = process.env.GCP_PROJECT_ID;
  if (!p) throw new UpstreamError("GCP_PROJECT_ID is not set.");
  return p;
}

export type VertexOptions = { transport?: Transport; project?: string; timeoutMs?: number; retryDelays?: readonly number[] };

/** Keys Vertex's response schema does not accept. */
const UNSUPPORTED = new Set(["$schema", "additionalProperties", "$id", "$defs", "definitions", "propertyNames"]);

function cleanSchema(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(cleanSchema);
  if (node && typeof node === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node)) {
      if (UNSUPPORTED.has(k)) continue;
      // Vertex accepts anyOf but not oneOf, and enum but not const. Both rewrites keep the meaning.
      if (k === "oneOf") out.anyOf = cleanSchema(v);
      else if (k === "const") out.enum = [v];
      else out[k] = cleanSchema(v);
    }
    return out;
  }
  return node;
}

export function responseSchemaFor(schema: ZodType<unknown>): unknown {
  return cleanSchema(z.toJSONSchema(schema as z.ZodType, { io: "output" }));
}

// Stricter than the default: block medium and above for each category.
const SAFETY_SETTINGS = [
  "HARM_CATEGORY_HATE_SPEECH",
  "HARM_CATEGORY_DANGEROUS_CONTENT",
  "HARM_CATEGORY_HARASSMENT",
  "HARM_CATEGORY_SEXUALLY_EXPLICIT",
].map((category) => ({ category, threshold: "BLOCK_MEDIUM_AND_ABOVE" }));

const judgeSchema = z.object({ score: z.number().min(0).max(1), unsupportedClaims: z.array(z.string()) });

export class VertexAi implements Ai {
  private readonly project: string;
  private readonly transport: Transport;
  private readonly timeoutMs?: number;
  private readonly retryDelays?: readonly number[];

  constructor(opts: VertexOptions = {}) {
    this.project = opts.project ?? projectId();
    this.transport = opts.transport ?? adcTransport(this.project);
    this.timeoutMs = opts.timeoutMs;
    this.retryDelays = opts.retryDelays;
  }

  /**
   * One logical AI call. Usage is charged once per logical call by the caller (chargeAi), not per retry: a
   * retry follows only a 429 or 5xx response, which Vertex rejected without doing the work (decision log).
   */
  private call(url: string, body: unknown, timeoutMs?: number): Promise<Json> {
    return callUpstream(this.transport, url, body, this.timeoutMs ?? timeoutMs, this.retryDelays);
  }

  async generate<T>(o: { system: string; user: string; schema: ZodType<T>; temperature?: number; wsId: string }) {
    const model = process.env.GEMINI_MODEL || "gemini-3.5-flash";
    const location = process.env.GEMINI_LOCATION || "global";
    const host = location === "global" ? "aiplatform.googleapis.com" : `${location}-aiplatform.googleapis.com`;
    const url = `https://${host}/v1/projects/${this.project}/locations/${location}/publishers/google/models/${model}:generateContent`;
    const responseSchema = responseSchemaFor(o.schema);
    let user = o.user;
    let lastError = "";

    for (let attempt = 0; attempt < 2; attempt++) {
      await chargeAi(o.wsId, 1);
      const res = await this.call(url, {
        systemInstruction: { parts: [{ text: o.system }] },
        contents: [{ role: "user", parts: [{ text: user }] }],
        generationConfig: {
          temperature: o.temperature ?? 0.2,
          responseMimeType: "application/json",
          responseSchema,
        },
        safetySettings: SAFETY_SETTINGS,
      }, GENERATE_TIMEOUT_MS);
      const blockReason = res?.promptFeedback?.blockReason;
      if (blockReason) throw new UpstreamError(`The model request was blocked by safety filters (${String(blockReason).slice(0, 40)}).`);
      const finish = res?.candidates?.[0]?.finishReason;
      if (finish && finish !== "STOP") {
        throw new UpstreamError(
          finish === "MAX_TOKENS"
            ? "The model output was cut off (MAX_TOKENS)."
            : `The model response was blocked or stopped early (${String(finish).slice(0, 40)}).`,
        );
      }
      const text = (res?.candidates?.[0]?.content?.parts ?? [])
        .map((p: { text?: string }) => p.text ?? "")
        .join("");
      let problem: string | null = null;
      try {
        const parsed = o.schema.safeParse(JSON.parse(text));
        if (parsed.success) {
          return {
            data: parsed.data,
            tokensIn: Number(res?.usageMetadata?.promptTokenCount ?? 0),
            tokensOut: Number(res?.usageMetadata?.candidatesTokenCount ?? 0),
            model,
          };
        }
        problem = parsed.error.message;
      } catch (e) {
        problem = `Response was not valid JSON (${describeError(e)}).`;
      }
      lastError = problem;
      user = `${o.user}\n\nYour previous reply was not valid: ${problem.slice(0, 600)}\nReply again with JSON that matches the schema exactly.`;
    }
    throw new UpstreamError(`Model output failed validation twice: ${lastError.slice(0, 200)}`);
  }

  async embed(texts: string[], wsId: string): Promise<number[][]> {
    if (texts.length === 0) return [];
    // One REST request per text, so one AI call per text.
    await chargeAi(wsId, texts.length);
    const model = process.env.EMBED_MODEL || "gemini-embedding-001";
    const region = process.env.GCP_REGION || "us-central1";
    const url = `https://${region}-aiplatform.googleapis.com/v1/projects/${this.project}/locations/${region}/publishers/google/models/${model}:predict`;
    const out: number[][] = [];
    // This model accepts one instance per request.
    for (let i = 0; i < texts.length; i += 5) {
      const batch = await Promise.all(
        texts.slice(i, i + 5).map((content) =>
          this.call(url, { instances: [{ content }], parameters: { outputDimensionality: EMBED_DIM } }),
        ),
      );
      for (const res of batch) {
        const values = res?.predictions?.[0]?.embeddings?.values;
        if (!Array.isArray(values) || values.length !== EMBED_DIM) {
          throw new UpstreamError(`Embedding length ${Array.isArray(values) ? values.length : "missing"}, expected ${EMBED_DIM}.`);
        }
        out.push(values as number[]);
      }
    }
    return out;
  }

  async rank(query: string, records: { id: string; title: string; content: string }[], wsId: string) {
    if (records.length === 0) return [];
    await chargeAi(wsId, 1);
    const url = `https://discoveryengine.googleapis.com/v1/projects/${this.project}/locations/global/rankingConfigs/default_ranking_config:rank`;
    const res = await this.call(url, {
      model: process.env.RANK_MODEL || "semantic-ranker-default-004",
      query,
      records,
      topN: records.length,
    });
    const ranked: { id: string; score: number }[] = (res?.records ?? []).map((r: { id: string; score: number }) => ({
      id: String(r.id),
      score: Number(r.score),
    }));
    const seen = new Set(ranked.map((r) => r.id));
    if (records.some((r) => !seen.has(r.id))) throw new UpstreamError("Ranking response is missing records.");
    return ranked.sort((a, b) => b.score - a.score);
  }

  async checkGrounding(
    answer: string,
    facts: { id: string; text: string }[],
    language: "en" | "es",
    wsId: string,
  ) {
    if (language === "es" && process.env.GROUNDING_ES === "judge") return this.judge(answer, facts, wsId);
    await chargeAi(wsId, 1);
    const url = `https://discoveryengine.googleapis.com/v1/projects/${this.project}/locations/global/groundingConfigs/default_grounding_config:check`;
    const res = await this.call(url, {
      answerCandidate: answer,
      facts: facts.map((f) => ({ factText: f.text, attributes: { id: f.id } })),
      groundingSpec: { citationThreshold: 0.6 },
    });
    if (typeof res?.supportScore !== "number") throw new UpstreamError("Grounding check returned no support score.");
    const claims: { claimText?: string; citationIndices?: number[] }[] = res.claims ?? [];
    return {
      score: res.supportScore as number,
      checker: "check_grounding_api" as const,
      unsupportedClaims: claims
        .filter((c) => !c.citationIndices?.length && c.claimText)
        .map((c) => c.claimText as string),
    };
  }

  /** Gemini judge fallback, used for Spanish only when GROUNDING_ES=judge. */
  private async judge(answer: string, facts: { id: string; text: string }[], wsId: string) {
    const r = await this.generate({
      wsId,
      temperature: 0,
      schema: judgeSchema,
      system:
        "You check whether an answer is supported by the given facts. Reply with JSON: score from 0 to 1 (share of the answer's claims the facts support) and unsupportedClaims (the claims they do not support, quoted from the answer).",
      user: `Facts:\n${facts.map((f) => `[${f.id}] ${f.text}`).join("\n")}\n\nAnswer:\n${answer}`,
    });
    return { score: r.data.score, checker: "gemini_judge" as const, unsupportedClaims: r.data.unsupportedClaims };
  }
}
