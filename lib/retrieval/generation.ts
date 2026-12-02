import { randomUUID } from "node:crypto";
import { ws } from "@/lib/db/paths";
import { getStore } from "@/lib/db/store";

/**
 * The workspace's content generation: one small document whose token changes whenever what answers may use
 * changes (publish, take offline, bring back online, retire, merge, document removal, drift apply, reset). Every
 * instance reads it once per retrieval and reloads its cached snapshot when the token differs, so a change made
 * on one Cloud Run instance takes effect on all of them at once.
 */
export type ContentGeneration = { token: string; at: string };

/**
 * Writes a new token. A blind write, so it can sit anywhere among a transaction's writes (it adds no read) and
 * two changes at once never conflict over it. Accepts a transaction or the store itself.
 */
export function bumpContentGeneration<R>(writer: { set<T>(path: string, data: T): R }, wsId: string): R {
  return writer.set<ContentGeneration>(ws(wsId).contentGeneration(), { token: randomUUID(), at: new Date().toISOString() });
}

/** The current token, or "" when the workspace has none yet. One document read. */
export async function readContentGeneration(wsId: string): Promise<string> {
  const doc = await getStore().get<ContentGeneration>(ws(wsId).contentGeneration());
  return doc?.token ?? "";
}
