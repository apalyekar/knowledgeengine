import { getAi } from "@/lib/ai/ai";
import { ws } from "@/lib/db/paths";
import { getStore } from "@/lib/db/store";
import type { Kb, Unit } from "@/lib/domain/schemas";

export const VECTOR_LIMIT = 10;

/**
 * Nearest published units by `published.embedding`. The equality prefilters (retrievable, kb, language) match
 * the Firestore vector index exactly. The draft embedding is never queried.
 */
export async function vectorSearch(
  wsId: string,
  text: string,
  kb: Kb,
  languages: ("en" | "es")[],
  limit: number = VECTOR_LIMIT,
): Promise<{ id: string; distance: number }[]> {
  const [vector] = await getAi().embed([text], wsId);
  return nearestPublished(wsId, vector, kb, languages, limit);
}

/** The same search with a query embedding the caller already has, so a question is embedded once. */
export async function nearestPublished(
  wsId: string,
  vector: number[],
  kb: Kb,
  languages: ("en" | "es")[],
  limit: number = VECTOR_LIMIT,
): Promise<{ id: string; distance: number }[]> {
  const perLanguage = await Promise.all(
    languages.map((language) =>
      getStore().findNearest<Unit>(
        ws(wsId).units(),
        "published.embedding",
        vector,
        [
          ["retrievable", "==", true],
          ["kb", "==", kb],
          ["language", "==", language],
        ],
        limit,
      ),
    ),
  );
  return perLanguage
    .flat()
    .filter((h) => h.doc.published !== null)
    .sort((a, b) => a.distance - b.distance)
    .map((h) => ({ id: h.doc.id, distance: h.distance }));
}
