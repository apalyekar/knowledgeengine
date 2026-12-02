"use client";

import { useId, useState } from "react";
import { OctagonAlert, Route } from "lucide-react";
import type { AnswerHandoff, AnswerRisk } from "@/lib/answer/answer";
import { RISK_BANNER } from "@/lib/copy/channels";
import { RISK_CATEGORY_LABELS } from "@/lib/copy/risk";

type RiskBannerProps = {
  risk: AnswerRisk;
  handoff: AnswerHandoff | null;
  hasTask: boolean;
};

const ICON = { size: 20, strokeWidth: 1.75, "aria-hidden": true } as const;

/**
 * Advocate risk banner (spec 7.17a, 8.8a). Urgent safety: a solid danger banner with white text and an icon,
 * the one exception to the no colored surfaces rule, because it must interrupt. A required process: a neutral
 * banner with the category name and, for appeals, the expedited request checkbox. Category labels are shown,
 * never tier codes. Other tiers show no banner.
 */
export function RiskBanner({ risk, handoff, hasTask }: RiskBannerProps) {
  const [expedited, setExpedited] = useState(risk.expedited);
  const checkboxId = useId();
  const helpId = useId();

  if (risk.tier === "R4") {
    return (
      <section role="alert" data-testid="risk-banner" data-variant="urgent" className="flex items-start gap-3 rounded-lg bg-danger px-4 py-3 text-white">
        <OctagonAlert {...ICON} className="mt-0.5 shrink-0" />
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="text-lead font-semibold">{RISK_BANNER.urgentTitle}</h2>
          <p className="text-body">{RISK_BANNER.urgentText}</p>
        </div>
      </section>
    );
  }
  if (risk.tier !== "R3") return null;

  const category = RISK_CATEGORY_LABELS[risk.category ?? "unclassified"] ?? RISK_CATEGORY_LABELS.unclassified;
  return (
    <section data-testid="risk-banner" data-variant="required" className="flex items-start gap-3 rounded-lg border border-line-strong bg-surface px-4 py-3">
      <Route {...ICON} className="mt-0.5 shrink-0 text-ink-secondary" />
      <div className="flex min-w-0 flex-col gap-2">
        <h2 className="text-lead font-semibold text-ink">{RISK_BANNER.requiredTitle(category)}</h2>
        <p className="text-body text-ink-secondary">{hasTask ? RISK_BANNER.requiredText : RISK_BANNER.requiredTextNoTask}</p>
        {handoff?.routeTo ? <p className="text-body text-ink">{RISK_BANNER.routeTo(handoff.routeTo)}</p> : null}
        {risk.category === "appeal" ? (
          <div className="flex items-start gap-2">
            <input
              id={checkboxId}
              type="checkbox"
              checked={expedited}
              onChange={(e) => setExpedited(e.target.checked)}
              aria-describedby={helpId}
              className="mt-0.5 size-4 shrink-0 accent-brand-700"
            />
            <div className="flex flex-col">
              <label htmlFor={checkboxId} className="text-body text-ink">
                {RISK_BANNER.expedited}
              </label>
              <span id={helpId} className="text-dense text-ink-secondary">
                {RISK_BANNER.expeditedHelp}
              </span>
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
