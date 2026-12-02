import type { Metadata } from "next";
import { Suspense } from "react";
import { ProposePhrases, ResultNotice, RiskPolicyDecision } from "@/components/platform/RiskPolicyForms";
import { PageHeader } from "@/components/shell/PageHeader";
import { StatusPill, type StatusTone } from "@/components/status/StatusPill";
import { LocalTime } from "@/components/studio/LocalTime";
import { Notice } from "@/components/studio/Notice";
import { EmptyState, Panel, PanelSkeleton } from "@/components/studio/Panel";
import { DataTable, Td, Th, rowClass } from "@/components/studio/table";
import { requirePageAccess } from "@/lib/auth/page";
import { can } from "@/lib/auth/permissions";
import { personaById } from "@/lib/auth/personas";
import { PLATFORM_COPY } from "@/lib/copy/platform";
import { RISK_CATEGORY_LABELS, RISK_POLICY_STATUS_LABELS } from "@/lib/copy/risk";
import { NAV } from "@/lib/copy/shell";
import { loadPolicyView, type PolicyDiff } from "@/lib/platform/riskPolicyView";
import { TIERS } from "@/lib/risk/decide";
import { getCurrentWorkspace } from "@/lib/workspace/current";

const C = PLATFORM_COPY.riskPolicy;

export const metadata: Metadata = { title: C.title };

const category = (c: string) => RISK_CATEGORY_LABELS[c] ?? c;
const language = (l: string) => C.languages[l] ?? l;
const name = (id: string | undefined) => (id && personaById(id)?.name) || id || "";

const STATUS_TONE: Record<keyof typeof RISK_POLICY_STATUS_LABELS, StatusTone> = {
  draft: "draft",
  in_review: "info",
  approved: "success",
  retired: "draft",
};

type TierInfo = { label?: string; meaning?: string; behavior?: string };
const tierInfo = (tiers: Record<string, unknown>, tier: string): TierInfo => {
  const t = tiers[tier];
  return t && typeof t === "object" ? (t as TierInfo) : {};
};

function PhraseList({ label, phrases }: { label: string; phrases: string[] }) {
  if (phrases.length === 0) return null;
  return (
    <div className="flex flex-wrap items-baseline gap-1">
      <span className="text-caption font-semibold text-ink-secondary">{label}:</span>
      {phrases.map((p) => (
        <code key={p} className="rounded-sm bg-canvas px-1.5 py-0.5 font-mono text-caption text-ink">
          {p}
        </code>
      ))}
    </div>
  );
}

function DiffView({ diff }: { diff: PolicyDiff }) {
  if (diff.rules.length === 0 && diff.routes.length === 0 && !diff.tiersChanged) return <p className="text-body text-ink-secondary">{C.noDiff}</p>;
  return (
    <ul aria-label={C.diffLabel} className="flex flex-col gap-3">
      {diff.tiersChanged ? <li className="text-body text-ink">{C.tiersChanged}</li> : null}
      {diff.rules.map((r) => (
        <li key={r.key} className="flex flex-col gap-1 rounded-md border border-line p-3">
          <p className="text-dense font-semibold text-ink">
            {C.ruleLabel(r.tier, category(r.category), language(r.language))}
            {r.kind === "added" ? `. ${C.newRule}` : r.kind === "removed" ? `. ${C.removedRule}` : ""}
          </p>
          <PhraseList label={C.added} phrases={r.addedPhrases} />
          <PhraseList label={C.removed} phrases={r.removedPhrases} />
        </li>
      ))}
      {diff.routes.map((r) => (
        <li key={r.category} className="text-body text-ink">
          {r.kind === "changed"
            ? C.routeChanged(category(r.category), r.from.routeTo, r.to.routeTo)
            : r.kind === "added"
              ? C.categoryAdded(category(r.category))
              : C.categoryRemoved(category(r.category))}
        </li>
      ))}
    </ul>
  );
}

const DONE: Record<string, string> = { proposed: C.propose.sent, approved: C.decide.approved, rejected: C.decide.rejected };

async function RiskPolicyScreen({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // Spec 6.1: the Admin proposes and Legal approves. The proxy also sends other roles to their home.
  const session = await requirePageAccess(["proposeRiskPolicy", "approveRiskPolicy"]);
  const { wsId, showcase } = await getCurrentWorkspace();
  const { active, proposal, versions } = await loadPolicyView(wsId);
  const doneParam = (await searchParams).done;
  const done = typeof doneParam === "string" ? DONE[doneParam] : undefined;
  const isLegal = can(session.role, "approveRiskPolicy");
  const isAdmin = can(session.role, "proposeRiskPolicy");
  const approval = active.approvals.at(-1);
  const count = (tier: string, lang: string) => active.rules.filter((r) => r.tier === tier && r.language === lang).length;
  // Two rules can share a tier, category and language; number the repeats so every option reads differently.
  const seen = new Map<string, number>();
  const ruleOptions = active.rules.map((rule) => {
    const base = C.ruleLabel(rule.tier, category(rule.category), language(rule.language));
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return { label: n === 1 ? base : C.ruleRepeat(base, n), rule };
  });

  return (
    <div className="flex flex-col gap-6">
      {showcase ? <Notice>{PLATFORM_COPY.showcaseNote}</Notice> : null}
      {done ? <ResultNotice text={done} /> : null}

      <Panel
        title={proposal ? C.proposalTitle(proposal.version) : C.proposalEmptyTitle}
        id="policy-proposal"
        aside={proposal ? <StatusPill tone="info" label={RISK_POLICY_STATUS_LABELS.in_review} /> : null}
      >
        {proposal ? (
          <div className="flex flex-col gap-4">
            <p className="text-dense text-ink-secondary">
              {C.proposedBy(name(proposal.proposedBy))}
              {proposal.proposedAt ? (
                <>
                  {", "}
                  <LocalTime iso={proposal.proposedAt} />
                </>
              ) : null}
            </p>
            {proposal.diff ? <DiffView diff={proposal.diff} /> : <p className="text-body text-ink-secondary">{C.noDiff}</p>}
            {isLegal ? (
              <div className="flex flex-col gap-2 border-t border-line pt-4">
                <h3 className="text-body font-semibold text-ink">{C.decide.title}</h3>
                <RiskPolicyDecision version={proposal.version} readOnly={showcase} />
              </div>
            ) : (
              <p className="text-dense text-ink-secondary">{C.decide.legalOnly}</p>
            )}
          </div>
        ) : (
          <EmptyState text={C.noProposal} />
        )}
      </Panel>

      {isAdmin ? (
        <Panel title={C.propose.title} id="policy-propose">
          {proposal ? (
            <p className="text-body text-ink-secondary">{C.propose.waiting}</p>
          ) : active.fallback ? (
            <p className="text-body text-ink-secondary">{C.propose.fallback}</p>
          ) : (
            <ProposePhrases baseVersion={active.version} rules={active.rules} options={ruleOptions} readOnly={showcase} />
          )}
        </Panel>
      ) : null}

      <section aria-labelledby="policy-active" className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <h2 id="policy-active" className="text-lead font-semibold text-ink">
            {C.activeTitle(active.version)}
          </h2>
          <p className="text-dense text-ink-secondary">{approval ? C.approvedBy(name(approval.by)) : C.seeded}</p>
          {active.fallback ? <Notice>{C.fallback}</Notice> : null}
          {active.matching ? <p className="text-dense text-ink-secondary">{active.matching}</p> : null}
        </div>

        <DataTable label={C.tiersLabel}>
          <thead>
            <tr>
              <Th>{C.tierColumns.tier}</Th>
              <Th>{C.tierColumns.meaning}</Th>
              <Th>{C.tierColumns.behavior}</Th>
              <Th>{C.tierColumns.rules}</Th>
            </tr>
          </thead>
          <tbody>
            {TIERS.map((tier) => {
              const info = tierInfo(active.tiers, tier);
              return (
                <tr key={tier} className={`${rowClass} align-top`}>
                  <Td className="whitespace-nowrap font-semibold">
                    {tier}
                    {info.label ? <span className="block text-caption font-normal text-ink-secondary">{info.label}</span> : null}
                  </Td>
                  <Td className="min-w-48">{info.meaning}</Td>
                  <Td className="min-w-64 text-ink-secondary">{info.behavior}</Td>
                  <Td className="whitespace-nowrap text-ink-secondary">{C.rulesCount(count(tier, "en"), count(tier, "es"))}</Td>
                </tr>
              );
            })}
          </tbody>
        </DataTable>

        <h3 className="mt-2 text-body font-semibold text-ink">{C.routesTitle}</h3>
        <DataTable label={C.routesLabel}>
          <thead>
            <tr>
              <Th>{C.routeColumns.category}</Th>
              <Th>{C.routeColumns.routeTo}</Th>
              <Th>{C.routeColumns.script}</Th>
              <Th>{C.routeColumns.task}</Th>
            </tr>
          </thead>
          <tbody>
            {Object.entries(active.categoryMap).map(([key, route]) => (
              <tr key={key} className={rowClass}>
                <Td className="font-semibold">{category(key)}</Td>
                <Td>{route.routeTo}</Td>
                <Td className="font-mono text-caption">{route.scriptUnitId}</Td>
                <Td className="font-mono text-caption">{route.taskUnitId ?? <span className="font-sans text-ink-secondary">{C.noTask}</span>}</Td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      </section>

      <section aria-labelledby="policy-history" className="flex flex-col gap-3">
        <h2 id="policy-history" className="text-lead font-semibold text-ink">
          {C.historyTitle}
        </h2>
        <DataTable label={C.historyLabel}>
          <thead>
            <tr>
              <Th align="right">{C.historyColumns.version}</Th>
              <Th>{C.historyColumns.status}</Th>
              <Th>{C.historyColumns.proposedBy}</Th>
              <Th>{C.historyColumns.decided}</Th>
            </tr>
          </thead>
          <tbody>
            {versions.map((v) => (
              <tr key={v.version} className={rowClass} data-testid="policy-version" data-status={v.status}>
                <Td align="right">{v.version}</Td>
                <Td>
                  <StatusPill tone={STATUS_TONE[v.status]} label={RISK_POLICY_STATUS_LABELS[v.status]} />
                </Td>
                <Td>{v.proposedBy ? name(v.proposedBy) : C.seeded}</Td>
                <Td className="text-ink-secondary">
                  {v.rejection
                    ? C.rejectedBy(name(v.rejection.by), v.rejection.comment)
                    : v.supersededBy
                      ? C.replacedBy(v.supersededBy)
                      : v.approvals.at(-1)
                        ? C.approvedBy(name(v.approvals.at(-1)?.by))
                        : ""}
                </Td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      </section>
    </div>
  );
}

/** Spec 7.17a: the governed risk policy. Current version, any proposed change with its diff, Legal's decision. */
export default function RiskPolicyPage({ searchParams }: PageProps<"/platform/risk-policy">) {
  return (
    <>
      <PageHeader title={C.title} description={C.description} breadcrumb={[{ label: NAV.groups.platform }, { label: NAV.items.riskPolicy }]} />
      <Suspense fallback={<PanelSkeleton rows={2} />}>
        <RiskPolicyScreen searchParams={searchParams} />
      </Suspense>
    </>
  );
}
