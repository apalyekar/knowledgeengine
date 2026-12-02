import type { NextRequest } from "next/server";
import { HttpError } from "@/lib/auth/guard";
import { ANSWER_COPY } from "@/lib/copy/answer";
import { GOVERNANCE_COPY } from "@/lib/copy/governance";

/** About 128 KB: a question is at most 4 KB and the history at most 4 turns. Larger bodies are not read. */
export const MAX_BODY_BYTES = 128 * 1024;

/**
 * The caller's address for the per address limit. Cloud Run appends the address it saw to x-forwarded-for, so
 * the last entry is trusted; earlier entries are whatever the client sent.
 */
export function clientAddress(req: NextRequest): string {
  const entries = req.headers.get("x-forwarded-for")?.split(",").map((s) => s.trim()).filter(Boolean) ?? [];
  return entries.at(-1) || "local";
}

/**
 * Reads a JSON object body of at most MAX_BODY_BYTES: a larger declared length is refused before reading, and a
 * body without one is cut off as soon as it passes the limit. Throws 413, or 400 for anything but an object.
 */
export async function limitedJsonBody(req: NextRequest): Promise<Record<string, unknown>> {
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) throw new HttpError(413, ANSWER_COPY.tooLong);
  const reader = req.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel();
        throw new HttpError(413, ANSWER_COPY.tooLong);
      }
      chunks.push(value);
    }
  }
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    parsed = null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new HttpError(400, GOVERNANCE_COPY.badRequest);
  return parsed as Record<string, unknown>;
}
