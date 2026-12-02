import Link from "next/link";
import type { ReactNode } from "react";
import { FileText } from "lucide-react";
import { ICON_INLINE } from "@/components/shell/icons";
import { Notice } from "@/components/studio/Notice";
import { Panel } from "@/components/studio/Panel";
import { StatusPill } from "@/components/status/StatusPill";
import type { AnswerCitation } from "@/lib/answer/answer";
import type { ConfidenceLevel } from "@/lib/answer/channelView";
import { ADVOCATE_COPY } from "@/lib/copy/channels";

type AnswerCardProps = {
  text: string;
  citations: AnswerCitation[];
  confidence: ConfidenceLevel | null;
  stale: boolean;
  abstained: boolean;
  notice?: string;
  whyHref?: string;
  /** Extra controls under the answer, such as the warm transfer button. */
  footer?: ReactNode;
};

/** Citation chip: unit title, version and source of record (spec 7.12). */
export function CitationChip({ citation }: { citation: AnswerCitation }) {
  return (
    <li
      data-testid="citation"
      data-unit={citation.unitId}
      data-version={citation.version}
      className="inline-flex max-w-full flex-wrap items-center gap-x-2 gap-y-0.5 rounded-md border border-line bg-surface px-2 py-1 text-dense"
    >
      <FileText {...ICON_INLINE} className="shrink-0 text-ink-muted" />
      <span className="font-semibold text-ink">{citation.title}</span>
      <span className="font-mono text-caption text-ink-secondary">{ADVOCATE_COPY.version(citation.version)}</span>
      <span className="text-caption text-ink-secondary">
        <span className="sr-only">{ADVOCATE_COPY.sourceOfRecord}: </span>
        {citation.sourceOfRecord ? <span className="font-mono">{citation.sourceOfRecord}</span> : ADVOCATE_COPY.noSourceOfRecord}
      </span>
    </li>
  );
}

export function WhyLink({ href }: { href: string }) {
  return (
    <Link
      href={href}
      data-testid="why-link"
      className="rounded-sm text-body font-semibold text-brand-700 underline-offset-4 hover:text-brand-800 hover:underline"
    >
      {ADVOCATE_COPY.whyThisAnswer}
    </Link>
  );
}

/**
 * Spec 8.7 answer card: the answer text, citation chips, a plain confidence label, the stale badge when a cited
 * unit has an update waiting, and the Why this answer link. Text is rendered as plain text, never as HTML.
 */
export function AnswerCard({ text, citations, confidence, stale, abstained, notice, whyHref, footer }: AnswerCardProps) {
  return (
    <Panel
      title={abstained ? ADVOCATE_COPY.abstainedTitle : ADVOCATE_COPY.answerTitle}
      id="answer-card"
      aside={
        stale ? (
          <span title={ADVOCATE_COPY.staleTooltip} data-testid="stale-badge">
            <StatusPill tone="stale" label={ADVOCATE_COPY.stale} />
          </span>
        ) : null
      }
    >
      <div className="flex flex-col gap-4" data-testid="answer-card" data-abstained={abstained}>
        {stale ? <p className="sr-only">{ADVOCATE_COPY.staleTooltip}</p> : null}
        <p data-testid="answer-text" className="text-lead whitespace-pre-line text-ink">
          {text}
        </p>
        {notice ? <Notice>{notice}</Notice> : null}
        {citations.length > 0 ? (
          <div className="flex flex-col gap-2">
            <h3 className="text-caption font-semibold text-ink-secondary">{ADVOCATE_COPY.sources}</h3>
            <ul className="flex flex-wrap gap-2">
              {citations.map((c) => (
                <CitationChip key={`${c.unitId}@${c.version}`} citation={c} />
              ))}
            </ul>
          </div>
        ) : null}
        {confidence || whyHref || footer ? (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3">
            <div className="flex flex-wrap items-center gap-3">
              {footer}
              {confidence ? (
                <p className="text-body text-ink-secondary" data-testid="confidence">
                  {ADVOCATE_COPY.confidence}: <span className="font-semibold text-ink">{ADVOCATE_COPY.confidenceLabels[confidence]}</span>
                </p>
              ) : null}
            </div>
            {whyHref ? <WhyLink href={whyHref} /> : null}
          </div>
        ) : null}
      </div>
    </Panel>
  );
}
