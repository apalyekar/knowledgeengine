import { shouldUseFakes } from "@/lib/ai/ai";
import { fakeGuard } from "./fakeGuard";
import { GcpGuard } from "./gcpGuard";

export interface Guard {
  screenPrompt(text: string, wsId: string): Promise<{ blocked: boolean; findings: string[] }>;
  screenResponse(text: string, wsId: string): Promise<{ blocked: boolean; findings: string[] }>;
  screenDocument(
    text: string,
    wsId: string,
  ): Promise<{ blocked: boolean; findings: { type: string; excerpt: string }[] }>;
  deidentify(text: string, wsId: string): Promise<{ text: string; findings: { infoType: string; count: number }[] }>;
}

/** Maximum characters sent per screening request. */
export const CHUNK = 10_000;
/** Characters shared by neighbouring chunks, so a phrase cannot hide on a chunk boundary. */
export const OVERLAP = 200;
/** Maximum characters per de-identification request. */
export const DEID_CHUNK = 50_000;

export function chunkText(text: string, size = CHUNK, overlap = OVERLAP): string[] {
  const out: string[] = [];
  for (let i = 0; ; i += size - overlap) {
    out.push(text.slice(i, i + size));
    if (i + size >= text.length) break;
  }
  return out;
}

/** Splits without overlap, preferring a whitespace boundary so ids and names stay whole. */
export function splitOnBoundary(text: string, size = DEID_CHUNK): string[] {
  const out: string[] = [];
  let i = 0;
  while (text.length - i > size) {
    let end = i + size;
    const ws = Math.max(text.lastIndexOf(" ", end), text.lastIndexOf("\n", end));
    if (ws > i + size / 2) end = ws + 1;
    out.push(text.slice(i, end));
    i = end;
  }
  out.push(text.slice(i));
  return out;
}

let live: Guard | undefined;

export function getGuard(): Guard {
  if (shouldUseFakes()) return fakeGuard;
  return (live ??= new GcpGuard());
}
