import { Lock } from "lucide-react";
import { ICON_INLINE } from "@/components/shell/icons";
import { Panel } from "@/components/studio/Panel";
import { StatusPill } from "@/components/status/StatusPill";
import type { RenderedScript } from "@/lib/answer/render";
import { ADVOCATE_COPY, SCRIPT_PANEL } from "@/lib/copy/channels";

type ScriptPanelProps = {
  scripts: RenderedScript[];
  /** Urgent safety scripts are clinically approved; every other script is approved by Legal. */
  clinical?: boolean;
  className?: string;
};

/**
 * Spec 8.7 script panel: approved lines shown exactly as stored, in a distinct quoted style, with the
 * verbatim class, the unit title and version. The text is rendered as plain text and never changed.
 */
export function ScriptPanel({ scripts, clinical = false, className }: ScriptPanelProps) {
  if (scripts.length === 0) return null;
  return (
    <Panel title={SCRIPT_PANEL.title} id="script-panel" className={className}>
      <div className="flex flex-col gap-4">
        {scripts.map((s) => (
          <figure key={`${s.unitId}@${s.version}`} data-testid="script" data-unit={s.unitId} className="flex flex-col gap-2">
            <blockquote className="flex flex-col gap-2 rounded-md bg-canvas px-4 py-3">
              {s.lines.map((line, i) => (
                <p key={i} data-testid="script-line" className="text-lead text-ink">
                  {line}
                </p>
              ))}
            </blockquote>
            <figcaption className="flex flex-wrap items-center gap-2 text-dense text-ink-secondary">
              <StatusPill
                tone={clinical ? "clinical" : "legal"}
                label={clinical ? SCRIPT_PANEL.verbatimClinical : SCRIPT_PANEL.verbatimLegal}
              />
              <Lock {...ICON_INLINE} className="shrink-0 text-ink-muted" />
              <span>
                {s.title}, {ADVOCATE_COPY.versionLong(s.version)}
              </span>
              <span className="text-ink-muted">{SCRIPT_PANEL.usage[s.usage]}</span>
            </figcaption>
          </figure>
        ))}
      </div>
    </Panel>
  );
}

/** The committed minimal message, shown in the same style when an approved script could not be served. */
export function FallbackScriptPanel({ lines, className }: { lines: string[]; className?: string }) {
  return (
    <Panel title={ADVOCATE_COPY.fallbackTitle} id="script-panel" className={className}>
      <div className="flex flex-col gap-2" data-testid="script" data-unit="fallback">
        <blockquote className="flex flex-col gap-2 rounded-md bg-canvas px-4 py-3">
          {lines.map((line, i) => (
            <p key={i} data-testid="script-line" className="text-lead text-ink">
              {line}
            </p>
          ))}
        </blockquote>
        <p className="text-dense text-ink-secondary">{ADVOCATE_COPY.fallbackNote}</p>
      </div>
    </Panel>
  );
}
