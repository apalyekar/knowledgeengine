import { z } from "zod";
import { MAX_QUESTION_BYTES } from "@/lib/answer/answer";
import { ANSWER_COPY } from "@/lib/copy/answer";
import { Kb, TaskStep, Trace, UnitBody } from "@/lib/domain/schemas";

/**
 * Request and response schemas for /api/v1 (spec 7.14 and 7.17a). The routes validate with the request schemas
 * and type their output with the response schemas, and the API screen renders both as JSON Schema, so the
 * reference cannot drift from the code.
 */

const hasText = (q: string) => /[\p{L}\p{N}]/u.test(q.trim());
const withinSize = (q: string) => Buffer.byteLength(q.trim(), "utf8") <= MAX_QUESTION_BYTES;

/** Review Focus 4: empty, blank, emoji only or punctuation only questions get "Please type a question." */
export const Question = z
  .string({ error: ANSWER_COPY.emptyQuestion })
  .refine(hasText, { message: ANSWER_COPY.emptyQuestion, abort: true })
  .refine(withinSize, { message: ANSWER_COPY.tooLong })
  .meta({ description: "The question, in English or Spanish. At most 4 KB in UTF 8.", example: "How much will my prescription cost?" });

const Channel = z.enum(["advocate", "member", "external"]);
const Language = z.enum(["auto", "en", "es"]);

export const AnswerBody = z.strictObject({
  question: Question,
  channel: Channel.optional().meta({
    description: "Optional. With a key it must match the key's channel. With a Platform Admin session it picks the channel to preview.",
  }),
  language: Language.optional().meta({ description: "auto (the default) detects English or Spanish." }),
  history: z
    .array(z.strictObject({ role: z.enum(["user", "assistant"]), text: z.string().max(4000) }))
    .max(4)
    .optional()
    .meta({ description: "The last turns of a conversation, oldest first, used only to rewrite a follow up question." }),
  options: z
    .strictObject({
      includeScripts: z.boolean().optional(),
      includeTask: z.boolean().optional(),
      maxWords: z.number().int().min(20).max(300).optional(),
    })
    .optional()
    .meta({ description: "Options can narrow what the key's channel allows, never widen it." }),
});
export type AnswerBody = z.infer<typeof AnswerBody>;

export const SearchBody = z.strictObject({
  question: Question,
  language: Language.optional(),
  limit: z.number().int().min(1).max(10).optional().meta({ description: "How many units to return. 5 by default." }),
});
export type SearchBody = z.infer<typeof SearchBody>;

// Responses

const Citation = z.object({
  unitId: z.string(),
  version: z.number().int(),
  title: z.string(),
  sourceOfRecord: z.string().nullable(),
  quote: z.string(),
});
const Script = z.object({
  unitId: z.string(),
  version: z.number().int(),
  title: z.string(),
  usage: z.enum(["opening", "closing", "disclaimer"]),
  lines: z.array(z.string()),
  verbatim: z.literal(true),
});
const Task = z.object({
  unitId: z.string(),
  version: z.number().int(),
  title: z.string(),
  trigger: z.string(),
  inputs: z.array(z.object({ name: z.string(), description: z.string() })),
  steps: z.array(TaskStep),
});
const AbstainReason = z.enum(["no_match", "insufficient_support", "out_of_scope", "medical_advice", "blocked"]);
const Lang = z.enum(["en", "es"]);

/** Risk for advocate and external keys (spec 7.17a). */
const FullRisk = z.object({
  tier: z.enum(["R0", "R1", "R2", "R3", "R4"]),
  category: z.string().optional(),
  decidedBy: z.enum(["rule", "model", "guardrail"]),
  expedited: z.boolean(),
});
const FullHandoff = z.object({ routeTo: z.string(), scriptUnitId: z.string(), taskUnitId: z.string().optional() });
/** Risk for member keys: whether the reply is an approved process, never a tier code. */
const MemberRisk = z
  .object({ level: z.enum(["urgent", "handoff"]), category: z.string().nullable() })
  .meta({ description: "Set when the reply is an approved process: urgent safety or a required handoff to a person." });
const MemberHandoff = z.object({ routeTo: z.string(), scriptUnitId: z.string() });

/** Advocate and external keys: spec 7.14 plus `risk` and `handoff` (7.17a). */
export const FullAnswer = z.object({
  traceId: z.string(),
  kb: Kb.nullable(),
  language: Lang,
  abstained: z.boolean(),
  abstainReason: AbstainReason.optional(),
  answer: z.string(),
  citations: z.array(Citation),
  scripts: z.array(Script),
  task: Task.nullable(),
  confidence: z.object({ retrieval: z.number().nullable(), grounding: z.number().nullable() }),
  stale: z.boolean(),
  risk: FullRisk.nullable(),
  handoff: FullHandoff.nullable(),
  notice: z.string().optional(),
});
export type FullAnswer = z.infer<typeof FullAnswer>;

/**
 * Member keys (spec 7.12): the answer, the approved lines to show word for word and the primary source. No tier
 * codes, confidence scores, stale flags, guided tasks, sources of record or unit ids beyond the cited unit.
 */
export const MemberAnswer = z.object({
  traceId: z.string(),
  kb: Kb.nullable(),
  language: Lang,
  abstained: z.boolean(),
  abstainReason: AbstainReason.optional(),
  answer: z.string().meta({ description: "For an urgent safety or required process reply, the approved script text, one line per row." }),
  citations: z
    .array(z.object({ unitId: z.string(), version: z.number().int(), title: z.string() }))
    .meta({ description: "The primary source, or the approved script for an urgent safety or required process reply." }),
  scripts: z.array(z.object({ usage: z.enum(["opening", "closing", "disclaimer"]).optional(), lines: z.array(z.string()), verbatim: z.literal(true) })),
  task: z.null(),
  risk: MemberRisk.nullable(),
  handoff: MemberHandoff.nullable(),
  notice: z.string().optional(),
});
export type MemberAnswer = z.infer<typeof MemberAnswer>;

const SearchResult = z.object({
  unitId: z.string(),
  version: z.number().int(),
  type: z.enum(["article", "task", "script"]),
  title: z.string(),
  summary: z.string(),
  score: z.number(),
  stale: z.boolean().optional().meta({ description: "Advocate and external keys only." }),
});
export const SearchResponse = z.object({
  kb: Kb,
  language: Lang,
  belowThreshold: z.boolean().meta({ description: "True when even the best match is too weak to answer from." }),
  results: z.array(SearchResult),
  risk: z
    .union([FullRisk, MemberRisk])
    .nullable()
    .meta({
      description:
        "Set when the question needs urgent safety help or a required process (spec 7.17a). Results are then empty: route the caller with handoff, or ask the answer endpoint for the approved script.",
    }),
  handoff: z.union([FullHandoff, MemberHandoff]).nullable(),
  notice: z.string().optional(),
});
export type SearchResponse = z.infer<typeof SearchResponse>;

export const UnitResponse = z.object({
  unitId: z.string(),
  version: z.number().int(),
  type: z.enum(["article", "task", "script"]),
  kb: Kb,
  language: Lang,
  title: z.string(),
  summary: z.string(),
  body: UnitBody,
  publishedAt: z.string(),
  stale: z.boolean().optional().meta({ description: "Advocate and external keys only." }),
});
export type UnitResponse = z.infer<typeof UnitResponse>;

export const TraceResponse = Trace;

export const ErrorResponse = z.object({
  error: z.string().meta({ description: "A plain message that says what to do first." }),
  code: z.enum([
    "invalid_request",
    "unauthorized",
    "forbidden",
    "not_found",
    "payload_too_large",
    "rate_limited",
    "daily_limit",
    "upstream_unavailable",
    "internal",
  ]),
});
export type ErrorCode = z.infer<typeof ErrorResponse>["code"];
