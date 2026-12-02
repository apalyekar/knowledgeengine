import { z, type ZodType } from "zod";
import { chargeAi } from "@/lib/workspace/usage";
import { EMBED_DIM } from "./constants";
import { scriptedResponse } from "./fakeScript";
import { tokens } from "./text";

const DIM = EMBED_DIM;

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Deterministic bag of hashed words, L2 normalised. Texts sharing words are closer. */
export function fakeEmbedding(text: string): number[] {
  const v = new Array<number>(DIM).fill(0);
  const words = tokens(text);
  for (const w of words.length ? words : [""]) {
    v[hash(w) % DIM] += 1;
    v[hash(`${w}#2`) % DIM] += 0.5;
  }
  const norm = Math.sqrt(v.reduce((a, b) => a + b * b, 0)) || 1;
  return v.map((x) => x / norm);
}

type JsonSchema = {
  type?: string | string[];
  enum?: unknown[];
  const?: unknown;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  default?: unknown;
  minItems?: number;
  minimum?: number;
};

/** Minimal schema valid value built from a JSON schema. */
export function defaultFor(s: JsonSchema): unknown {
  if (s.const !== undefined) return s.const;
  if (s.default !== undefined) return s.default;
  if (s.enum?.length) return s.enum[0];
  const alt = s.anyOf ?? s.oneOf;
  if (alt?.length) return defaultFor(alt.find((a) => a.type !== "null") ?? alt[0]);
  const t = Array.isArray(s.type) ? (s.type.find((x) => x !== "null") ?? "null") : s.type;
  switch (t) {
    case "string":
      return "";
    case "number":
    case "integer":
      return s.minimum ?? 0;
    case "boolean":
      return false;
    case "array":
      return Array.from({ length: s.minItems ?? 0 }, () => defaultFor(s.items ?? {}));
    case "object": {
      const out: Record<string, unknown> = {};
      for (const k of s.required ?? []) out[k] = defaultFor(s.properties?.[k] ?? {});
      return out;
    }
    default:
      return null;
  }
}

export type GenerateRequest = { system: string; user: string; wsId: string };
export type Matcher = string | RegExp | ((req: GenerateRequest) => boolean);
export type Responder = (req: GenerateRequest) => unknown;

/** Deterministic Ai for tests and local work. Tests register responders with `respond`. */
export class FakeAi {
  private responders: { match: Matcher; fn: Responder }[] = [];
  readonly calls: GenerateRequest[] = [];

  /** Later registrations win. A string or RegExp matcher is tested against `system` plus `user`. */
  respond(match: Matcher, fn: Responder): void {
    this.responders.unshift({ match, fn });
  }

  reset(): void {
    this.responders = [];
    this.calls.length = 0;
  }

  private matches(m: Matcher, req: GenerateRequest): boolean {
    const text = `${req.system}\n${req.user}`;
    if (typeof m === "string") return text.includes(m);
    if (m instanceof RegExp) return m.test(text);
    return m(req);
  }

  async generate<T>(o: { system: string; user: string; schema: ZodType<T>; temperature?: number; wsId: string }) {
    await chargeAi(o.wsId, 1);
    const req = { system: o.system, user: o.user, wsId: o.wsId };
    this.calls.push(req);
    const hit = this.responders.find((r) => this.matches(r.match, req));
    // Test responders first, then a browser test's scripted output for this workspace, then schema defaults.
    const scripted = hit ? undefined : scriptedResponse(req);
    const raw = hit
      ? hit.fn(req)
      : (scripted ?? defaultFor(z.toJSONSchema(o.schema as z.ZodType, { io: "output" }) as JsonSchema));
    const data = o.schema.parse(raw);
    return {
      data,
      tokensIn: Math.ceil((o.system.length + o.user.length) / 4),
      tokensOut: Math.ceil(JSON.stringify(data).length / 4),
      model: "fake-model",
    };
  }

  async embed(texts: string[], wsId: string): Promise<number[][]> {
    if (texts.length === 0) return [];
    await chargeAi(wsId, texts.length);
    return texts.map(fakeEmbedding);
  }

  async rank(query: string, records: { id: string; title: string; content: string }[], wsId: string) {
    if (records.length === 0) return [];
    await chargeAi(wsId, 1);
    const q = new Set(tokens(query));
    return records
      .map((r) => {
        const words = tokens(`${r.title} ${r.content}`);
        const hits = words.filter((w) => q.has(w)).length;
        return { id: r.id, score: q.size ? hits / Math.sqrt(words.length || 1) / Math.sqrt(q.size) : 0 };
      })
      .sort((a, b) => b.score - a.score);
  }

  async checkGrounding(answer: string, facts: { id: string; text: string }[], language: "en" | "es", wsId: string) {
    void language;
    await chargeAi(wsId, 1);
    const known = new Set(facts.flatMap((f) => tokens(f.text)));
    const sentences = answer.split(/(?<=[.!?])\s+/).filter((s) => tokens(s).length > 0);
    if (!sentences.length) return { score: 0, checker: "check_grounding_api" as const, unsupportedClaims: [] };
    const unsupported: string[] = [];
    let supported = 0;
    for (const s of sentences) {
      const t = tokens(s);
      if (t.filter((w) => known.has(w)).length / t.length >= 0.7) supported += 1;
      else unsupported.push(s);
    }
    return {
      score: supported / sentences.length,
      checker: "check_grounding_api" as const,
      unsupportedClaims: unsupported,
    };
  }
}

export const fakeAi = new FakeAi();
