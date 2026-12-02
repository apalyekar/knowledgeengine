import { z } from "zod";
import { HttpError } from "@/lib/auth/guard";
import { RISK_COPY } from "@/lib/copy/risk";
import { ws } from "@/lib/db/paths";
import { getStore } from "@/lib/db/store";
import { RiskPolicy } from "@/lib/domain/schemas";
import { AUDIT_ACTIONS, audit } from "@/lib/governance/audit";
import { assertPersona, Denied, ensureCan, governedTransaction, nowIso, type Actor } from "@/lib/governance/common";
import committedPolicy from "@/seed/riskPolicy.json";
import { UNCLASSIFIED_CATEGORY } from "./classify";
import { TIERS } from "./decide";
import { normalizeForMatch } from "./rules";

/** A `riskPolicy/{version}` document: the schema's fields plus who proposed it and how it was decided. */
export const StoredRiskPolicy = RiskPolicy.extend({
  matching: z.string().optional(),
  proposedBy: z.string().optional(),
  proposedAt: z.string().optional(),
  baseVersion: z.number().int().optional(),
  rejection: z.object({ by: z.string(), role: z.string(), at: z.string(), comment: z.string() }).optional(),
  supersededBy: z.number().int().optional(),
  retiredAt: z.string().optional(),
});
export type StoredRiskPolicy = z.infer<typeof StoredRiskPolicy>;
export type RiskPolicyVersion = StoredRiskPolicy & { version: number };
/** `fallback` is set when the workspace policy could not be read and the committed seed policy is used. */
export type ActivePolicy = RiskPolicyVersion & { fallback?: true };

/** Another instance may serve a superseded policy for at most this long; this instance clears it at once. */
export const POLICY_CACHE_TTL_MS = 30_000;

type Entry = { at: number; policy: Promise<ActivePolicy> };
const cache = new Map<string, Entry>();
const generation = new Map<string, number>();

/** Forgets the workspace's cached active policy. Called on approval and when a workspace is seeded or reset. */
export function invalidateRiskPolicyCache(wsId: string): void {
  generation.set(wsId, (generation.get(wsId) ?? 0) + 1);
  cache.delete(wsId);
}

/** The committed policy from seed/riskPolicy.json, used only when a workspace's own policy cannot be read. */
function fallbackPolicy(): ActivePolicy {
  const { version, ...rest } = committedPolicy as { version: number } & Record<string, unknown>;
  return { ...StoredRiskPolicy.parse(rest), version, fallback: true };
}

async function listVersions(wsId: string): Promise<RiskPolicyVersion[]> {
  const docs = await getStore().list<StoredRiskPolicy>(ws(wsId).riskPolicies());
  return docs
    .filter((d) => /^\d+$/.test(d.id))
    .map(({ id, ...doc }) => ({ ...doc, version: Number(id) }))
    .sort((a, b) => a.version - b.version);
}

async function loadActive(wsId: string): Promise<ActivePolicy> {
  const approved = (await listVersions(wsId)).filter((v) => v.status === "approved");
  const latest = approved.at(-1);
  const parsed = latest && StoredRiskPolicy.safeParse(latest);
  if (latest && parsed?.success) return { ...parsed.data, version: latest.version };
  console.error("Risk policy missing or not valid, using the committed policy", wsId);
  return fallbackPolicy();
}

/**
 * The workspace's active risk policy: the highest approved version. Cached per workspace for 30 seconds and
 * cleared on approval, seed and reset. If the store cannot be read, or the workspace has no valid approved
 * policy, the committed seed policy is returned with `fallback: true`, so the rule floor always runs. A failed
 * read is not cached.
 */
export function getActivePolicy(wsId: string, now: number = Date.now()): Promise<ActivePolicy> {
  const hit = cache.get(wsId);
  if (hit && now - hit.at < POLICY_CACHE_TTL_MS) return hit.policy;
  const gen = generation.get(wsId) ?? 0;
  const policy = loadActive(wsId).catch((e: unknown) => {
    console.error("Risk policy read failed, using the committed policy", e instanceof Error ? e.name : "error");
    if (cache.get(wsId) === entry) cache.delete(wsId);
    return fallbackPolicy();
  });
  const entry: Entry = { at: now, policy };
  cache.set(wsId, entry);
  // A load that finished after an invalidation is not served again.
  void entry.policy.then(() => {
    if ((generation.get(wsId) ?? 0) !== gen && cache.get(wsId) === entry) cache.delete(wsId);
  });
  return entry.policy;
}

const Rules = RiskPolicy.shape.rules;
const CategoryMap = RiskPolicy.shape.categoryMap;
const ProposalInput = z.object({
  baseVersion: z.number().int().positive(),
  tiers: RiskPolicy.shape.tiers.optional(),
  rules: z.unknown().optional(),
  categoryMap: z.unknown().optional(),
});
export type ProposalInput = {
  baseVersion: number;
  tiers?: RiskPolicy["tiers"];
  rules?: RiskPolicy["rules"];
  categoryMap?: RiskPolicy["categoryMap"];
};

const DecisionInput = z.object({
  version: z.number().int().positive(),
  decision: z.enum(["approved", "rejected"]),
  comment: z.string().optional(),
});
export type PolicyDecisionInput = z.infer<typeof DecisionInput>;

const bad = (message: string) => new HttpError(400, message);

/** Checks that a proposed policy keeps the safety floor and that every rule can be routed. Throws a 400. */
function validateProposal(p: Pick<RiskPolicy, "tiers" | "rules" | "categoryMap">): void {
  for (const tier of TIERS) {
    const t = p.tiers[tier];
    if (!t || typeof t !== "object") throw bad(RISK_COPY.missingTier);
  }
  for (const rule of p.rules) {
    const combinations = rule.combinations ?? [];
    const wholeMessages = rule.wholeMessages ?? [];
    if (rule.phrases.length === 0 && combinations.length === 0 && wholeMessages.length === 0) throw bad(RISK_COPY.emptyPhrase);
    if ([...rule.phrases, ...wholeMessages].some((ph) => normalizeForMatch(ph) === "")) throw bad(RISK_COPY.emptyPhrase);
    if (combinations.some((c) => c.groups.some((g) => g.some((w) => normalizeForMatch(w) === "")))) throw bad(RISK_COPY.emptyPhrase);
    if (!p.categoryMap[rule.category]) throw bad(RISK_COPY.unmapped);
  }
  const safety = (language: string) => p.rules.some((r) => r.tier === "R4" && r.category === "safety" && r.language === language);
  if (!p.categoryMap.safety || !safety("en") || !safety("es")) throw bad(RISK_COPY.needsSafety);
  if (!p.categoryMap[UNCLASSIFIED_CATEGORY]) throw bad(RISK_COPY.needsUnclassified);
}

/**
 * Admin proposes a new risk policy version (spec 7.17a, acceptance 22f), built on the active version named in
 * `baseVersion`, replacing any of tiers, rules and categoryMap. The proposal waits for Legal and is never
 * active until approved. One proposal may wait at a time, and a proposal on a version that is no longer
 * active is refused with a 409. Audited.
 */
export async function proposePolicy(wsId: string, actor: Actor, patch: ProposalInput): Promise<RiskPolicyVersion> {
  assertPersona(actor);
  await ensureCan(wsId, actor, "proposeRiskPolicy", { type: "riskPolicy", id: "proposal" });
  const input = ProposalInput.safeParse(patch);
  if (!input.success) throw bad(RISK_COPY.invalid);
  const { baseVersion, tiers } = input.data;
  const rules = input.data.rules === undefined ? undefined : Rules.safeParse(input.data.rules);
  const categoryMap = input.data.categoryMap === undefined ? undefined : CategoryMap.safeParse(input.data.categoryMap);
  if (rules?.success === false || categoryMap?.success === false) throw bad(RISK_COPY.invalid);
  if (!tiers && !rules && !categoryMap) throw bad(RISK_COPY.noChange);

  const versions = await listVersions(wsId);
  if (versions.some((v) => v.status === "in_review")) throw new HttpError(409, RISK_COPY.pending);
  const active = versions.filter((v) => v.status === "approved").at(-1);
  if (!active || active.version !== baseVersion) throw new HttpError(409, RISK_COPY.stale);

  const content = {
    tiers: tiers ?? active.tiers,
    rules: rules?.data ?? active.rules,
    categoryMap: categoryMap?.data ?? active.categoryMap,
  };
  const same = (k: keyof typeof content) => JSON.stringify(content[k]) === JSON.stringify(active[k]);
  const changed = (["tiers", "rules", "categoryMap"] as const).filter((k) => !same(k));
  if (changed.length === 0) throw bad(RISK_COPY.noChange);
  validateProposal(content);

  const version = (versions.at(-1)?.version ?? 0) + 1;
  const doc: StoredRiskPolicy = {
    ...content,
    ...(active.matching ? { matching: active.matching } : {}),
    status: "in_review",
    approvals: [],
    proposedBy: actor.personaId,
    proposedAt: nowIso(),
    baseVersion,
  };
  const paths = ws(wsId);
  await governedTransaction(wsId, actor, { type: "riskPolicy", id: String(version) }, async (tx) => {
    const existing = await tx.get<StoredRiskPolicy>(paths.riskPolicy(version));
    if (existing) throw new HttpError(409, existing.status === "in_review" ? RISK_COPY.pending : RISK_COPY.changed);
    const base = await tx.get<StoredRiskPolicy>(paths.riskPolicy(baseVersion));
    if (base?.status !== "approved") throw new HttpError(409, RISK_COPY.stale);
    tx.set(paths.riskPolicy(version), doc);
  });
  await audit(wsId, {
    actorId: actor.personaId,
    actorRole: actor.role,
    action: AUDIT_ACTIONS.risk_policy_proposed,
    targetType: "riskPolicy",
    targetId: String(version),
    before: { version: baseVersion },
    after: { version, status: "in_review", changed },
  });
  return { ...doc, version };
}

/**
 * Legal approves or rejects a waiting proposal (spec 7.17a, acceptance 22f). Nobody decides their own
 * proposal. Approval makes the proposal the active version and retires the version it was built on, which
 * must still be the active one; rejection needs a comment and leaves the active version in place. Audited.
 */
export async function decidePolicy(wsId: string, actor: Actor, decision: PolicyDecisionInput): Promise<RiskPolicyVersion> {
  assertPersona(actor);
  await ensureCan(wsId, actor, "approveRiskPolicy", { type: "riskPolicy", id: String(decision?.version ?? "") });
  const input = DecisionInput.safeParse(decision);
  if (!input.success) throw bad(RISK_COPY.badRequest);
  const { version, decision: verdict } = input.data;
  const comment = input.data.comment?.trim() ?? "";
  if (verdict === "rejected" && !comment) throw bad(RISK_COPY.commentRequired);

  const paths = ws(wsId);
  const at = nowIso();
  const result = await governedTransaction(wsId, actor, { type: "riskPolicy", id: String(version) }, async (tx) => {
    const doc = await tx.get<StoredRiskPolicy>(paths.riskPolicy(version));
    if (!doc) throw new HttpError(404, RISK_COPY.notFound);
    if (doc.status !== "in_review") throw new HttpError(409, RISK_COPY.notWaiting);
    if (doc.proposedBy === actor.personaId) throw new Denied("ownRiskPolicyProposal", RISK_COPY.ownProposal);
    if (verdict === "rejected") {
      const next: StoredRiskPolicy = { ...doc, status: "retired", retiredAt: at, rejection: { by: actor.personaId, role: actor.role, at, comment } };
      tx.set(paths.riskPolicy(version), next);
      return next;
    }
    const baseVersion = doc.baseVersion;
    const base = baseVersion === undefined ? null : await tx.get<StoredRiskPolicy>(paths.riskPolicy(baseVersion));
    if (baseVersion === undefined || base?.status !== "approved") throw new HttpError(409, RISK_COPY.stale);
    const next: StoredRiskPolicy = {
      ...doc,
      status: "approved",
      approvals: [...doc.approvals, { by: actor.personaId, role: actor.role, at }],
    };
    tx.set(paths.riskPolicy(baseVersion), { ...base, status: "retired", retiredAt: at, supersededBy: version });
    tx.set(paths.riskPolicy(version), next);
    return next;
  });
  if (verdict === "approved") invalidateRiskPolicyCache(wsId);
  await audit(wsId, {
    actorId: actor.personaId,
    actorRole: actor.role,
    action: verdict === "approved" ? AUDIT_ACTIONS.risk_policy_approved : AUDIT_ACTIONS.risk_policy_rejected,
    targetType: "riskPolicy",
    targetId: String(version),
    before: { status: "in_review", baseVersion: result.baseVersion ?? null },
    after: verdict === "approved" ? { status: "approved", active: version } : { status: "retired", comment },
  });
  return { ...result, version };
}
