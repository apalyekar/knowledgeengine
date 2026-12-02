"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { DRIFT_SCREEN } from "@/lib/copy/drift";

const KEY = "ae.driftGuideHidden";

/**
 * A short three step guide for first time visitors to Document changes (Authors and Admins, who may compare). Hiding it is remembered in this browser
 * only; without storage (a private window, blocked site data) it simply shows.
 */
export function DriftGuide({ latestChangeHref }: { latestChangeHref?: string }) {
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reads a per browser preference after hydration
      if (window.localStorage.getItem(KEY) === "1") setHidden(true);
    } catch {
      // Storage unavailable: keep showing the guide.
    }
  }, []);
  if (hidden) return null;
  return (
    <section aria-labelledby="drift-guide-title" data-testid="drift-guide" className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h2 id="drift-guide-title" className="text-body font-semibold text-ink">
          {DRIFT_SCREEN.guideTitle}
        </h2>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setHidden(true);
            try {
              window.localStorage.setItem(KEY, "1");
            } catch {
              // Storage unavailable: hidden for this visit only.
            }
          }}
        >
          {DRIFT_SCREEN.guideHide}
        </Button>
      </div>
      <ol className="flex list-decimal flex-col gap-1 pl-5 text-body text-ink-secondary">
        {DRIFT_SCREEN.guideSteps.map((step, i) => (
          <li key={step}>
            {step}
            {/* Authors submit drafts from the change page; Approvals is for approvers, who do not see this guide. */}
            {i === 2 && latestChangeHref ? (
              <>
                {" "}
                <Link
                  href={latestChangeHref}
                  data-testid="drift-guide-change"
                  className="rounded-sm font-semibold text-brand-800 underline underline-offset-2 hover:text-brand-700"
                >
                  {DRIFT_SCREEN.guideOpenChange}
                </Link>
              </>
            ) : null}
          </li>
        ))}
      </ol>
    </section>
  );
}
