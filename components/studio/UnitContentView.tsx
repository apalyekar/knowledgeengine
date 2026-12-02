import { Lock } from "lucide-react";
import { ICON_INLINE } from "@/components/shell/icons";
import { EDITOR } from "@/lib/copy/studio";
import type { UnitBody } from "@/lib/domain/schemas";
import { FlowPreview } from "./UnitEditor/TaskEditor";

/** Read only rendering of a unit body, for the review screen and the library. */
export function UnitContentView({ summary, body }: { summary: string; body: UnitBody }) {
  return (
    <div className="flex flex-col gap-4" data-testid="unit-content">
      {summary ? <p className="text-lead text-ink-secondary">{summary}</p> : null}
      {body.type === "article" ? (
        <div className="flex flex-col gap-4">
          {body.sections.map((s, i) => (
            <section key={i} className="flex flex-col gap-1">
              <h3 className="text-body font-semibold text-ink">{s.heading}</h3>
              <p className="text-body whitespace-pre-wrap text-ink">{s.text}</p>
            </section>
          ))}
        </div>
      ) : body.type === "task" ? (
        <div className="flex flex-col gap-4">
          <div>
            <p className="text-caption font-semibold text-ink-secondary">{EDITOR.triggerLabel}</p>
            <p className="text-body text-ink">{body.trigger}</p>
          </div>
          {body.inputs.length ? (
            <div>
              <p className="text-caption font-semibold text-ink-secondary">{EDITOR.inputsTitle}</p>
              <ul className="mt-1 flex flex-col gap-0.5">
                {body.inputs.map((x, i) => (
                  <li key={i} className="text-body text-ink">
                    <span className="font-semibold">{x.name}</span>
                    {x.description ? `: ${x.description}` : ""}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <FlowPreview steps={body.steps} />
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <p className="text-dense text-ink-secondary">
            {EDITOR.usageLabel}: {EDITOR.usages[body.usage]}
          </p>
          <ol className="flex flex-col gap-2">
            {body.lines.map((l, i) => (
              <li key={`${l.id}${i}`} className="flex flex-col gap-1 rounded-md bg-canvas px-3 py-2">
                <span className="inline-flex items-center gap-1 self-start text-caption font-semibold text-legal">
                  <Lock {...ICON_INLINE} />
                  {l.label}
                </span>
                <p className="text-body font-medium text-ink">{l.text}</p>
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}
