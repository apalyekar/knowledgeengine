import { z } from "zod";
import { getAi } from "@/lib/ai/ai";
import type { ArticleBody, ScriptBody, TaskBody, Unit, UnitBody } from "@/lib/domain/schemas";
import { TRANSLATE_SYSTEM, translateUser } from "@/lib/prompts/translate";

const base = { title: z.string(), summary: z.string() };

/** What the model returns for each type: the same shape as the English body, text fields only. */
export const TranslationSchemas = {
  article: z.object({ ...base, sections: z.array(z.object({ heading: z.string(), text: z.string() })) }),
  task: z.object({
    ...base,
    trigger: z.string(),
    inputs: z.array(z.object({ name: z.string(), description: z.string() })),
    steps: z.array(z.object({ id: z.string(), text: z.string(), branchConditions: z.array(z.string()) })),
  }),
  script: z.object({ ...base, lines: z.array(z.object({ id: z.string(), text: z.string() })) }),
};

/** The model returned fewer items than the English unit has. No Spanish unit is saved from it. */
export class TranslationIncompleteError extends Error {
  constructor() {
    super("The translation was incomplete.");
    this.name = "TranslationIncompleteError";
  }
}

export type Translated = { title: string; summary: string; body: UnitBody };

/** The English text fields in the shape the model translates. */
function sourceFor(unit: Pick<Unit, "title" | "summary" | "body">): unknown {
  const { title, summary, body } = unit;
  switch (body.type) {
    case "article":
      return { title, summary, sections: body.sections };
    case "task":
      return {
        title,
        summary,
        trigger: body.trigger,
        inputs: body.inputs,
        steps: body.steps.map((s) => ({
          id: s.id,
          text: s.text,
          branchConditions: (s.branches ?? []).map((b) => b.condition),
        })),
      };
    case "script":
      return { title, summary, lines: body.lines.map((l) => ({ id: l.id, text: l.text })) };
  }
}

/**
 * Translates one English unit with Gemini. The result keeps the English structure: ids, step order, kinds,
 * branch targets, system names and the verbatim label come from the English body, and only text comes from
 * the model. A Spanish script is a proposal until Legal approves it, so its approvedTextHash stays empty.
 */
export async function translateUnit(
  unit: Pick<Unit, "title" | "summary" | "body">,
  wsId: string,
): Promise<Translated> {
  const body = unit.body;
  const ai = getAi();
  const call = {
    system: TRANSLATE_SYSTEM,
    user: translateUser(JSON.stringify(sourceFor(unit))),
    temperature: 0,
    wsId,
  };

  if (body.type === "article") {
    const { data } = await ai.generate({ ...call, schema: TranslationSchemas.article });
    if (data.sections.length < body.sections.length) throw new TranslationIncompleteError();
    const out: ArticleBody = {
      type: "article",
      sections: body.sections.map((s, i) => ({
        heading: data.sections[i]?.heading ?? s.heading,
        text: data.sections[i]?.text ?? s.text,
      })),
    };
    return { title: data.title, summary: data.summary, body: out };
  }
  if (body.type === "task") {
    const { data } = await ai.generate({ ...call, schema: TranslationSchemas.task });
    const short =
      data.inputs.length < body.inputs.length ||
      data.steps.length < body.steps.length ||
      body.steps.some((st, i) => (data.steps[i]?.branchConditions.length ?? 0) < (st.branches?.length ?? 0));
    if (short) throw new TranslationIncompleteError();
    const out: TaskBody = {
      type: "task",
      trigger: data.trigger,
      inputs: body.inputs.map((inp, i) => ({
        name: data.inputs[i]?.name ?? inp.name,
        description: data.inputs[i]?.description ?? inp.description,
      })),
      steps: body.steps.map((s, i) => {
        const t = data.steps[i];
        return {
          ...s,
          text: t?.text ?? s.text,
          ...(s.branches
            ? { branches: s.branches.map((b, j) => ({ ...b, condition: t?.branchConditions[j] ?? b.condition })) }
            : {}),
        };
      }),
    };
    return { title: data.title, summary: data.summary, body: out };
  }
  const { data } = await ai.generate({ ...call, schema: TranslationSchemas.script });
  if (data.lines.length < body.lines.length) throw new TranslationIncompleteError();
  const out: ScriptBody = {
    type: "script",
    usage: body.usage,
    lines: body.lines.map((l, i) => ({ ...l, text: data.lines[i]?.text ?? l.text })),
    approvedTextHash: "",
  };
  return { title: data.title, summary: data.summary, body: out };
}
