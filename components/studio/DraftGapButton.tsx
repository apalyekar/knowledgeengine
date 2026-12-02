"use client";

import { useState, useTransition, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { useHydrated } from "@/components/useHydrated";
import { GAP_COPY, GAPS_SCREEN } from "@/lib/copy/gaps";
import { STUDIO_COMMON } from "@/lib/copy/studio";
import { Notice } from "./Notice";

type Result = { tone: "success" | "danger"; text: string; href?: string } | null;
type DraftResponse = { unitId?: string; created?: boolean; kind?: "answer" | "note"; error?: string } | null;

/**
 * "Draft an answer" for one unanswered question (spec 7.17a). The request drafts before it answers, so the button
 * stays busy until the draft is saved; then the list refreshes to show the draft's status.
 */
export function DraftGapButton({
  gapId,
  question,
  editor,
  disabled,
  variant = "secondary",
  draft,
  previous,
}: {
  /** A retired or rejected earlier draft, shown above the button so a new one can be made. */
  previous?: ReactNode;
  /** The saved draft's status and link, rendered on the server. When present the button is not shown. */
  draft?: ReactNode;
  gapId: string;
  question: string;
  /** The viewer can open the unit editor; otherwise the draft opens in the library. */
  editor: boolean;
  disabled?: boolean;
  variant?: "primary" | "secondary";
}) {
  const router = useRouter();
  const ready = useHydrated();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result>(null);
  const [refreshing, startRefresh] = useTransition();
  const statusId = `draft-gap-${gapId}-status`;

  const run = async () => {
    setBusy(true);
    setResult(null);
    try {
      const res = await fetch(`/api/internal/gaps/${encodeURIComponent(gapId)}/draft`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      const data = (await res.json().catch(() => null)) as DraftResponse;
      if (!res.ok || !data?.unitId) {
        setResult({ tone: "danger", text: typeof data?.error === "string" ? data.error : STUDIO_COMMON.requestFailed });
        return;
      }
      const id = encodeURIComponent(data.unitId);
      const text = !data.created ? GAP_COPY.existing : data.kind === "note" ? GAP_COPY.noSource : GAP_COPY.drafted;
      setResult({ tone: "success", text, href: editor ? `/studio/units/${id}` : `/studio/library/${id}` });
      startRefresh(() => router.refresh());
    } catch {
      setResult({ tone: "danger", text: STUDIO_COMMON.requestFailed });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col items-start gap-2" data-testid="draft-gap" data-gap={gapId} data-ready={ready ? "true" : "false"}>
      {draft ? null : previous}
      {draft ?? (
        <Button variant={variant} size="sm" onClick={run} disabled={disabled || busy || refreshing} aria-describedby={statusId}>
          {busy ? GAPS_SCREEN.drafting : GAPS_SCREEN.draft}
          <span className="sr-only">: {question}</span>
        </Button>
      )}
      <div id={statusId} aria-live="polite" className="w-full max-w-sm">
        {busy ? <p className="text-dense text-ink-secondary">{GAPS_SCREEN.drafting}</p> : null}
        {result?.tone === "success" && draft ? (
          // Once the list shows the draft, the message stays for screen readers only, so the row stays compact.
          <p role="status" className="sr-only">
            {result.text}
          </p>
        ) : result ? (
          <Notice tone={result.tone} className="text-dense">
            <span>{result.text}</span>
            {result.href && !draft ? (
              <>
                {" "}
                <Link href={result.href} className="rounded-sm font-semibold text-brand-800 underline underline-offset-2 hover:text-brand-700">
                  {GAPS_SCREEN.openDraft}
                </Link>
              </>
            ) : null}
          </Notice>
        ) : null}
      </div>
    </div>
  );
}
