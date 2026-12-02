import "server-only";
import { getStore } from "@/lib/db/store";
import { ws } from "@/lib/db/paths";
import type { Thresholds } from "@/lib/domain/schemas";
import { clampThresholds, DEFAULT_THRESHOLDS } from "./thresholdRules";

export { DEFAULT_THRESHOLDS } from "./thresholdRules";

/**
 * The workspace's saved thresholds, with defaults for missing values and every value clamped to its bounds.
 * This is what the Settings editor shows and edits.
 */
export async function getSavedThresholds(wsId: string): Promise<Thresholds> {
  const saved = (await getStore().get<Partial<Thresholds>>(ws(wsId).thresholds())) ?? {};
  return clampThresholds({ ...DEFAULT_THRESHOLDS, ...saved });
}

/**
 * Test only: with fake AI and the in memory store outside production, the fake word overlap ranker scores far
 * below the live ranker the search floor is set for, so tests (and the browser test route `dev/fake-ai`) may
 * store a lower search score. It is never honoured with live AI, Firestore or in production.
 */
export function fakeRankerMode(): boolean {
  return process.env.AI === "fake" && process.env.STORE === "memory" && process.env.NODE_ENV !== "production";
}

/** The thresholds the engine uses: the saved values clamped to their bounds, apart from the test only case above. */
export async function getThresholds(wsId: string): Promise<Thresholds> {
  const saved = (await getStore().get<Partial<Thresholds>>(ws(wsId).thresholds())) ?? {};
  const t = clampThresholds({ ...DEFAULT_THRESHOLDS, ...saved });
  const low = saved.retrievalMin;
  if (fakeRankerMode() && typeof low === "number" && Number.isFinite(low) && low >= 0 && low < t.retrievalMin) return { ...t, retrievalMin: low };
  return t;
}
