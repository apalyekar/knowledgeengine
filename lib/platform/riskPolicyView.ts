import "server-only";
import { ws } from "@/lib/db/paths";
import { getStore } from "@/lib/db/store";
import type { RiskPolicy } from "@/lib/domain/schemas";
import { getActivePolicy, StoredRiskPolicy, type ActivePolicy, type RiskPolicyVersion } from "@/lib/risk/policy";

type Rule = RiskPolicy["rules"][number];
type Route = RiskPolicy["categoryMap"][string];

export const ruleKey = (r: Pick<Rule, "tier" | "category" | "language">) => `${r.tier}|${r.category}|${r.language}`;

export type RuleChange = {
  key: string;
  tier: string;
  category: string;
  language: string;
  kind: "changed" | "added" | "removed";
  addedPhrases: string[];
  removedPhrases: string[];
  combinationsChanged: boolean;
};

export type RouteChange =
  | { kind: "changed"; category: string; from: Route; to: Route }
  | { kind: "added"; category: string; to: Route }
  | { kind: "removed"; category: string; from: Route };

export type PolicyDiff = { rules: RuleChange[]; routes: RouteChange[]; tiersChanged: boolean };

/** Every phrase a rule set holds per rule key, and its word combinations, for comparison. */
function byKey(rules: readonly Rule[]): Map<string, { rule: Rule; phrases: Set<string>; combinations: string }> {
  const out = new Map<string, { rule: Rule; phrases: Set<string>; combinations: string }>();
  for (const rule of rules) {
    const key = ruleKey(rule);
    const entry = out.get(key) ?? { rule, phrases: new Set<string>(), combinations: "" };
    rule.phrases.forEach((p) => entry.phrases.add(p));
    // Whole message phrases are compared with the combinations: both stay as they are in a phrase proposal.
    entry.combinations += JSON.stringify([rule.combinations ?? [], rule.wholeMessages ?? []]);
    out.set(key, entry);
  }
  return out;
}

/** What a proposed policy changes against the version it was built on: phrases per rule, routes and tiers. */
export function diffPolicies(base: Pick<RiskPolicy, "tiers" | "rules" | "categoryMap">, next: Pick<RiskPolicy, "tiers" | "rules" | "categoryMap">): PolicyDiff {
  const a = byKey(base.rules);
  const b = byKey(next.rules);
  const rules: RuleChange[] = [];
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const before = a.get(key);
    const after = b.get(key);
    const rule = (after ?? before)!.rule;
    const addedPhrases = [...(after?.phrases ?? [])].filter((p) => !before?.phrases.has(p));
    const removedPhrases = [...(before?.phrases ?? [])].filter((p) => !after?.phrases.has(p));
    const combinationsChanged = (before?.combinations ?? "") !== (after?.combinations ?? "");
    if (before && after && addedPhrases.length === 0 && removedPhrases.length === 0 && !combinationsChanged) continue;
    rules.push({
      key,
      tier: rule.tier,
      category: rule.category,
      language: rule.language,
      kind: !before ? "added" : !after ? "removed" : "changed",
      addedPhrases,
      removedPhrases,
      combinationsChanged,
    });
  }
  const routes: RouteChange[] = [];
  for (const category of new Set([...Object.keys(base.categoryMap), ...Object.keys(next.categoryMap)])) {
    const from = base.categoryMap[category];
    const to = next.categoryMap[category];
    if (from && to) {
      if (JSON.stringify(from) !== JSON.stringify(to)) routes.push({ kind: "changed", category, from, to });
    } else if (to) routes.push({ kind: "added", category, to });
    else if (from) routes.push({ kind: "removed", category, from });
  }
  return { rules, routes, tiersChanged: JSON.stringify(base.tiers) !== JSON.stringify(next.tiers) };
}

export type PolicyView = {
  active: ActivePolicy;
  proposal: (RiskPolicyVersion & { diff: PolicyDiff | null }) | null;
  versions: RiskPolicyVersion[];
};

/** The risk policy screen's data: the active version, any proposal waiting for Legal with its diff, and history. */
export async function loadPolicyView(wsId: string): Promise<PolicyView> {
  const docs = await getStore().list<StoredRiskPolicy>(ws(wsId).riskPolicies());
  const versions = docs
    .filter((d) => /^\d+$/.test(d.id))
    .map(({ id, ...doc }) => ({ ...doc, version: Number(id) }) as RiskPolicyVersion)
    .sort((x, y) => y.version - x.version);
  // Read the active version from the store, not the answer path's 30 second cache, so a decision shows at once.
  // Without a valid approved version, the policy the engine falls back to is shown and labelled.
  const latest = versions.find((v) => v.status === "approved");
  const active: ActivePolicy = latest && StoredRiskPolicy.safeParse(latest).success ? latest : await getActivePolicy(wsId);
  const waiting = versions.find((v) => v.status === "in_review") ?? null;
  const base = waiting ? versions.find((v) => v.version === waiting.baseVersion) : undefined;
  return {
    active,
    proposal: waiting ? { ...waiting, diff: base ? diffPolicies(base, waiting) : null } : null,
    versions,
  };
}
