"use client";

import { Plus, Trash2 } from "lucide-react";
import { ICON_INLINE } from "@/components/shell/icons";
import { Button } from "@/components/ui/button";
import { EDITOR } from "@/lib/copy/studio";
import type { ArticleBody } from "@/lib/domain/schemas";
import { inputClass, textareaClass } from "../fields";

type ArticleEditorProps = {
  body: ArticleBody;
  onChange: (body: ArticleBody) => void;
  readOnly: boolean;
};

/** Spec 7.7 article editor: one heading and one markdown text area per section. */
export function ArticleEditor({ body, onChange, readOnly }: ArticleEditorProps) {
  const update = (i: number, patch: Partial<ArticleBody["sections"][number]>) =>
    onChange({ ...body, sections: body.sections.map((s, j) => (j === i ? { ...s, ...patch } : s)) });

  return (
    <fieldset className="flex flex-col gap-4">
      <legend className="mb-2 text-lead font-semibold text-ink">{EDITOR.sectionsTitle}</legend>
      {body.sections.map((section, i) => {
        const n = i + 1;
        const headingId = `section-${i}-heading`;
        const textId = `section-${i}-text`;
        return (
          <div key={i} className="flex flex-col gap-2 rounded-lg border border-line p-3" data-testid="article-section">
            <div className="flex items-end gap-2">
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <label htmlFor={headingId} className="text-dense font-semibold text-ink">
                  {EDITOR.sectionHeading(n)}
                </label>
                <input
                  id={headingId}
                  value={section.heading}
                  readOnly={readOnly}
                  onChange={(e) => update(i, { heading: e.target.value })}
                  className={inputClass}
                />
              </div>
              {!readOnly ? (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={EDITOR.removeSection(n)}
                  onClick={() => onChange({ ...body, sections: body.sections.filter((_, j) => j !== i) })}
                >
                  <Trash2 {...ICON_INLINE} />
                </Button>
              ) : null}
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor={textId} className="text-dense font-semibold text-ink">
                {EDITOR.sectionText(n)}
              </label>
              <textarea
                id={textId}
                value={section.text}
                readOnly={readOnly}
                rows={5}
                aria-describedby={`${textId}-help`}
                onChange={(e) => update(i, { text: e.target.value })}
                className={textareaClass}
              />
              <p id={`${textId}-help`} className="text-caption text-ink-muted">
                {EDITOR.sectionTextHelp}
              </p>
            </div>
          </div>
        );
      })}
      {!readOnly ? (
        <div>
          <Button variant="secondary" size="sm" onClick={() => onChange({ ...body, sections: [...body.sections, { heading: "", text: "" }] })}>
            <Plus {...ICON_INLINE} />
            {EDITOR.addSection}
          </Button>
        </div>
      ) : null}
    </fieldset>
  );
}
