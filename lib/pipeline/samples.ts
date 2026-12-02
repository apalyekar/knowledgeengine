import fs from "node:fs/promises";
import path from "node:path";
import type { Kb } from "@/lib/domain/schemas";

/**
 * The four sample sources (authored in seed/sources). All are pharmacy content: the call scripts hold the
 * pharmacy help line's pricing disclaimer, which must share a knowledge base with the Rx explainer for the
 * duplicate check to flag the pair (spec 7.1, 7.6).
 */
export const SAMPLES = {
  rx: { file: "rx-pricing.md", kb: "pharmacy" },
  refill: { file: "refill-procedure.md", kb: "pharmacy" },
  scripts: { file: "call-scripts.md", kb: "pharmacy" },
  vendorFaq: { file: "vendor-faq.md", kb: "pharmacy" },
} as const satisfies Record<string, { file: string; kb: Kb }>;

export type SampleKey = keyof typeof SAMPLES;

export const isSampleKey = (v: unknown): v is SampleKey =>
  typeof v === "string" && Object.prototype.hasOwnProperty.call(SAMPLES, v);

/** Returns the sample file, or null when it has not been authored yet. */
export async function readSample(key: SampleKey): Promise<{ name: string; bytes: Uint8Array; kb: Kb } | null> {
  const { file, kb } = SAMPLES[key];
  try {
    const buf = await fs.readFile(path.join(process.cwd(), "seed", "sources", file));
    return { name: file, bytes: new Uint8Array(buf), kb };
  } catch {
    return null;
  }
}
