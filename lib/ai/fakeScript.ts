import { z } from "zod";

/**
 * Scripted fake model output for local end to end runs (decision log: scripted fake AI for browser tests).
 * Only on the browser test server (E2E_FAKE_SCRIPTS=1) with fake AI and the in memory store outside production: a browser test registers, for its own
 * workspace, the structured output the model would return for prompts that contain given text. Everything
 * else in the answer path (rules, retrieval, threshold, citation subset and grounding checks, verbatim
 * rendering) runs for real. Unit tests register responders on the fake AI directly and never use this.
 */

export const FakeRuleSchema = z.object({
  /** Every string must appear in the prompt (system plus user) for the rule to apply. */
  match: z.array(z.string().min(1).max(500)).min(1).max(8),
  /** The structured output returned for a matching prompt; it is still parsed by the caller's schema. */
  response: z.record(z.string(), z.unknown()),
});
export type FakeRule = z.infer<typeof FakeRuleSchema>;

export const MAX_FAKE_RULES = 20;
const MAX_WORKSPACES = 500;
const KEY = "__answerEngineFakeScripts";

/** Kept on globalThis so every route bundle in the dev server shares one registry. */
function registry(): Map<string, FakeRule[]> {
  const g = globalThis as unknown as Record<string, Map<string, FakeRule[]> | undefined>;
  return (g[KEY] ??= new Map());
}

/**
 * Scripts are allowed only when the browser test server asks for them (E2E_FAKE_SCRIPTS=1, set in
 * playwright.config.ts), with fake AI and the in memory store, never in a production build.
 */
export function fakeScriptsEnabled(): boolean {
  return (
    process.env.E2E_FAKE_SCRIPTS === "1" &&
    process.env.AI === "fake" &&
    process.env.STORE === "memory" &&
    process.env.NODE_ENV !== "production"
  );
}

/** Replaces the rules for one workspace. The oldest workspace is dropped past the size limit. */
export function setFakeScript(wsId: string, rules: FakeRule[]): void {
  const map = registry();
  map.delete(wsId);
  if (rules.length) map.set(wsId, rules.slice(0, MAX_FAKE_RULES));
  while (map.size > MAX_WORKSPACES) map.delete(map.keys().next().value!);
}

/** The scripted output for a prompt, or undefined. The first matching rule wins. */
export function scriptedResponse(req: { system: string; user: string; wsId: string }): unknown {
  if (!fakeScriptsEnabled()) return undefined;
  const rules = registry().get(req.wsId);
  if (!rules) return undefined;
  const text = `${req.system}\n${req.user}`;
  return rules.find((r) => r.match.every((m) => text.includes(m)))?.response;
}
