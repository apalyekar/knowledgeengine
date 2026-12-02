import { z } from "zod";

/**
 * How answers are shown on the member chat. No store access, so the Settings form can use it in the browser.
 * The advocate view always shows citations (advocates must see the source of record), the Answer API always
 * returns them (callers decide what to show), and the trace always records them; none of that is configurable.
 */
export const AnswerDisplayInput = z.object({ showMemberSources: z.boolean() }).strict();
export type AnswerDisplayRules = z.infer<typeof AnswerDisplayInput>;

/** The stored document: the rules plus a version that goes up by one on every saved change, and who saved it. */
export type AnswerDisplaySettings = AnswerDisplayRules & { version: number; updatedAt: string | null; updatedBy: string | null };

export const DEFAULT_ANSWER_DISPLAY: AnswerDisplaySettings = { showMemberSources: true, version: 1, updatedAt: null, updatedBy: null };

/** Reads a stored document; a missing or damaged value falls back to the default (sources shown). */
export function normalizeAnswerDisplay(raw: unknown): AnswerDisplaySettings {
  const doc = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    showMemberSources: typeof doc.showMemberSources === "boolean" ? doc.showMemberSources : DEFAULT_ANSWER_DISPLAY.showMemberSources,
    version: typeof doc.version === "number" && Number.isInteger(doc.version) && doc.version > 0 ? doc.version : 1,
    updatedAt: typeof doc.updatedAt === "string" ? doc.updatedAt : null,
    updatedBy: typeof doc.updatedBy === "string" ? doc.updatedBy : null,
  };
}
