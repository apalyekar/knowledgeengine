import "server-only";
import { ws } from "@/lib/db/paths";
import { getStore } from "@/lib/db/store";
import type { Intent } from "@/lib/domain/schemas";
import { loadSnapshot, type Snapshot } from "@/lib/retrieval/cache";
import { applyReviewRules } from "@/lib/retrieval/reviewServing";
import { getActivePolicy } from "@/lib/risk/policy";
import { AdvocateExamplesDoc, buildAdvocateExamples, type AdvocateExampleGroup } from "./advocateExamples";
import { buildExamples, type Suggestion } from "./suggestions";
import defaultAdvocateExamples from "@/seed/advocateExamples.json";

type Lang = "en" | "es";
export type ExampleSet = Record<Lang, Suggestion[]>;

/**
 * Lists built per content snapshot: the snapshot is reloaded whenever the workspace's content generation
 * changes (publish, take offline, removal, seed or reset), so a new snapshot means freshly built lists, and the
 * old ones go with the old snapshot. The key also names the risk policy version, which filters the examples.
 */
const built = new WeakMap<Snapshot, Map<string, ExampleSet>>();

/**
 * Example questions in both languages for a channel, built on the server from approved content
 * (buildExamples). Best effort: if the content cannot be read the lists are empty and the screen simply shows
 * none.
 */
export async function exampleQuestions(wsId: string, channel: "member" | "advocate"): Promise<ExampleSet> {
  try {
    const [snapshot, policy] = await Promise.all([loadSnapshot(wsId), getActivePolicy(wsId)]);
    // Pieces the review and expiry rules stopped serving give no examples; which ones depends on the time.
    const { snapshot: serving, dropped } = applyReviewRules(snapshot, policy.categoryMap);
    const key = `${channel}|${policy.version}|${dropped.map((d) => d.id).sort().join(",")}`;
    const cached = built.get(snapshot)?.get(key);
    if (cached) return cached;
    const intents = await getStore().list<Intent>(ws(wsId).intents());
    const set: ExampleSet = {
      en: buildExamples({ intents, units: serving.units, language: "en", channel, policy }),
      es: buildExamples({ intents, units: serving.units, language: "es", channel, policy }),
    };
    const forSnapshot = built.get(snapshot) ?? new Map<string, ExampleSet>();
    forSnapshot.set(key, set);
    built.set(snapshot, forSnapshot);
    return set;
  } catch (e) {
    console.error("Example questions failed", e instanceof Error ? e.name : "error");
    return { en: [], es: [] };
  }
}

/**
 * The advocate view's grouped example questions from the seeded list (`settings/advocateExamples`), filtered by
 * serving content (taking offline and the review rules included). A workspace created before the list was seeded
 * has no copy, so it uses the built in default list (the same file the seed copies), never the member examples.
 * One document read per page view. Best effort: on a failed read the screen shows none.
 */
export async function advocateExampleGroups(wsId: string): Promise<AdvocateExampleGroup[]> {
  try {
    const [snapshot, policy, raw] = await Promise.all([loadSnapshot(wsId), getActivePolicy(wsId), getStore().get<unknown>(ws(wsId).advocateExamples())]);
    const parsed = AdvocateExamplesDoc.safeParse(raw ?? defaultAdvocateExamples);
    const doc = parsed.success ? parsed.data : AdvocateExamplesDoc.parse(defaultAdvocateExamples);
    const { snapshot: serving } = applyReviewRules(snapshot, policy.categoryMap);
    return buildAdvocateExamples({ doc, units: serving.units, policy });
  } catch (e) {
    console.error("Advocate examples failed", e instanceof Error ? e.name : "error");
    return [];
  }
}
