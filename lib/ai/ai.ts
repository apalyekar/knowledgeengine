import type { ZodType } from "zod";
import { fakeAi } from "./fakeAi";
import { VertexAi } from "./vertexAi";

export { UpstreamError } from "./errors";

export { EMBED_DIM } from "./constants";

export interface Ai {
  generate<T>(o: {
    system: string;
    user: string;
    schema: ZodType<T>;
    temperature?: number;
    wsId: string;
  }): Promise<{ data: T; tokensIn: number; tokensOut: number; model: string }>;
  embed(texts: string[], wsId: string): Promise<number[][]>;
  rank(
    query: string,
    records: { id: string; title: string; content: string }[],
    wsId: string,
  ): Promise<{ id: string; score: number }[]>;
  checkGrounding(
    answer: string,
    facts: { id: string; text: string }[],
    language: "en" | "es",
    wsId: string,
  ): Promise<{ score: number; checker: "check_grounding_api" | "gemini_judge"; unsupportedClaims: string[] }>;
}

/** Fakes when AI=fake, or when no GCP project is configured and AI is not forced live. */
export function shouldUseFakes(): boolean {
  if (process.env.AI === "fake") return true;
  if (process.env.AI === "live") return false;
  return !process.env.GCP_PROJECT_ID;
}

let live: Ai | undefined;

export function getAi(): Ai {
  if (shouldUseFakes()) return fakeAi;
  return (live ??= new VertexAi());
}
