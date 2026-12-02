import { z } from "zod";

/** Dates are ISO 8601 strings in the domain; adapters store them as given. */
const isoDate = z.string();
export const EMBEDDING_DIMENSIONS = 768;
/** Embeddings are plain number arrays in the domain; the Firestore adapter converts to vector values. */
export const Embedding = z.array(z.number()).length(EMBEDDING_DIMENSIONS);

export const Kb = z.enum(["pharmacy", "member_services"]);
export const Language = z.enum(["en", "es"]);
export const RegulatedClass = z.enum(["none", "legal", "clinical"]);
export const UnitStatus = z.enum(["draft", "in_review", "changes_requested", "approved", "retired"]);
export const UnitOrigin = z.enum(["ai_extracted", "human_authored", "ai_proposed_update", "ai_translated"]);
export const ReviewStage = z.enum(["peer", "legal", "clinical"]);
export const RiskTier = z.enum(["R0", "R1", "R2", "R3", "R4"]);

// Sources
export const Section = z.object({
  id: z.string(),
  heading: z.string(),
  text: z.string(),
  hash: z.string(),
  startOffset: z.number().int(),
  endOffset: z.number().int(),
});

export const Source = z.object({
  title: z.string(),
  kb: Kb,
  ownerId: z.string(),
  sourceOfRecord: z.object({ system: z.string(), reference: z.string() }),
  currentVersion: z.number().int(),
  status: z.enum(["ingesting", "needs_attention", "ready", "retired"]),
  diagnosis: z.object({
    docType: z.string(),
    quality: z.enum(["good", "fair", "poor"]),
    issues: z.array(z.string()),
    language: z.string(),
  }),
  createdAt: isoDate,
  updatedAt: isoDate,
});

export const SourceVersion = z.object({
  gcsUri: z.string(),
  rawHash: z.string(),
  scrubbedText: z.string(),
  phiFindings: z.array(z.object({ infoType: z.string(), count: z.number().int() })),
  sections: z.array(Section),
  ingestedAt: isoDate,
  ingestedBy: z.string(),
});

// Unit bodies
export const ArticleBody = z.object({
  type: z.literal("article"),
  sections: z.array(z.object({ heading: z.string(), text: z.string() })),
});

export const TaskStep = z.object({
  id: z.string(),
  kind: z.enum(["instruction", "input", "lookup", "decision", "subtask", "escalate"]),
  text: z.string(),
  system: z.string().optional(),
  branches: z.array(z.object({ condition: z.string(), next: z.string() })).optional(),
  subtaskUnitId: z.string().optional(),
  next: z.string().optional(),
});

export const TaskBody = z.object({
  type: z.literal("task"),
  trigger: z.string(),
  inputs: z.array(z.object({ name: z.string(), description: z.string() })),
  steps: z.array(TaskStep),
});

export const ScriptBody = z.object({
  type: z.literal("script"),
  usage: z.enum(["opening", "closing", "disclaimer"]),
  lines: z.array(
    z.object({ id: z.string(), text: z.string(), verbatim: z.literal(true), label: z.literal("Verbatim (Legal)") }),
  ),
  approvedTextHash: z.string(),
});

/** Discriminated on `type`, which always equals the unit's own `type` field. */
export const UnitBody = z.discriminatedUnion("type", [ArticleBody, TaskBody, ScriptBody]);

export const SourceRef = z.object({
  sourceId: z.string(),
  sourceVersion: z.number().int(),
  sectionId: z.string(),
  sectionHash: z.string(),
});

/**
 * Set by drift (spec 7.13) when a unit's source document changed: which change, and the working version it
 * applied to. A never published unit shows a "Source changed" warning while its version still equals
 * `unitVersion`; the Author's next edit moves past it.
 */
export const SourceChange = z.object({
  alertId: z.string(),
  sourceId: z.string(),
  fromVersion: z.number().int(),
  toVersion: z.number().int(),
  unitVersion: z.number().int(),
  /** The working version drift proposed. Publishing it, or a later version, settles the change. */
  proposedVersion: z.number().int().optional(),
  at: isoDate,
});

export const Published = z.object({
  version: z.number().int(),
  title: z.string(),
  summary: z.string(),
  body: UnitBody,
  searchText: z.string(),
  embedding: Embedding,
  approvedTextHash: z.string().optional(),
  publishedAt: isoDate,
  publishedBy: z.string(),
  /**
   * The review and expiry dates this version was approved with. The earlier of these and the working copy's dates
   * applies at serving time, so a renewal takes effect only once published (decision log 2026-12-01). Absent on
   * copies published before dates were recorded; the working copy's dates apply alone then.
   */
  reviewBy: isoDate.optional(),
  expiresAt: isoDate.nullable().optional(),
});

export const Unit = z
  .object({
    type: z.enum(["article", "task", "script"]),
    kb: Kb,
    language: Language,
    variantGroupId: z.string(),
    title: z.string(),
    summary: z.string(),
    body: UnitBody,
    regulatedClass: RegulatedClass,
    intentIds: z.array(z.string()),
    domain: z.string(),
    topic: z.string(),
    subtopic: z.string(),
    ownerId: z.string(),
    // Working copy
    version: z.number().int(),
    status: UnitStatus,
    contentHash: z.string(),
    draftEmbedding: Embedding.nullable(),
    // Serving copy
    published: Published.nullable(),
    retrievable: z.boolean(),
    servingState: z.enum(["live", "stale"]).nullable(),
    sourceRefs: z.array(SourceRef),
    sourceChange: SourceChange.nullable().optional(),
    /**
     * Taken offline by an approver: answers do not use the piece (retrievable is false) until it is brought back
     * online, or a newer version is approved and published. Not retired: history and status are unchanged.
     */
    offline: z
      .object({
        at: isoDate,
        by: z.string(),
        role: z.string(),
        reason: z.string(),
        /** The published version and content hash when it went offline, to tell whether it changed since. */
        publishedVersion: z.number().int(),
        publishedHash: z.string(),
      })
      .nullable()
      .optional(),
    reviewBy: isoDate,
    expiresAt: isoDate.nullable(),
    /**
     * Recorded when the serving rules stopped serving the piece on their own (review date plus grace passed for a
     * type set to go offline, or the expiry date passed), for display and the audit log. Serving never depends on
     * it: the same rule is computed on every read (decision log 2026-12-01). Cleared once the rule no longer applies.
     */
    reviewOffline: z.object({ reason: z.enum(["review", "expired"]), at: isoDate }).nullable().optional(),
    canonicalOf: z.array(z.string()).nullable(),
    translationOf: z.string().nullable(),
    embeddingModel: z.string(),
    origin: UnitOrigin,
    aiRationale: z.string(),
    aiConfidence: z.number(),
    createdAt: isoDate,
    updatedAt: isoDate,
  })
  .refine((u) => u.body.type === u.type, { message: "Unit body type must match the unit type", path: ["body", "type"] })
  .refine((u) => !u.retrievable || u.published !== null, {
    message: "A retrievable unit must have a published copy",
    path: ["retrievable"],
  })
  .refine((u) => (u.servingState === null) === (u.published === null), {
    message: "servingState must be null exactly when there is no published copy",
    path: ["servingState"],
  });

export const UnitVersion = z.object({
  version: z.number().int(),
  type: z.enum(["article", "task", "script"]),
  title: z.string(),
  summary: z.string(),
  body: UnitBody,
  contentHash: z.string(),
  status: UnitStatus,
  changeSummary: z.string(),
  createdAt: isoDate,
  createdBy: z.string().optional(),
  /** Where this version came from, when it differs from a person editing: a drift proposal or its translation. */
  origin: UnitOrigin.optional(),
});

// Taxonomy and graph
export const Intent = z.object({
  domain: z.string(),
  topic: z.string(),
  subtopic: z.string(),
  label: z.string(),
  exampleQuestions: z.array(z.string()),
});

export const Edge = z.object({
  from: z.string(),
  to: z.string(),
  type: z.enum(["explains", "uses", "requires_disclaimer", "escalates_to", "duplicate_of", "variant_of"]),
  createdBy: z.string(),
});

// Checks, reviews, drift, audit
export const CheckResult = z.object({
  check: z.string(),
  status: z.enum(["pass", "warn", "fail"]),
  detail: z.string(),
  evidence: z.string(),
});

export const CheckRun = z.object({
  targetType: z.enum(["source", "unit"]),
  targetId: z.string(),
  version: z.number().int(),
  results: z.array(CheckResult),
  ranAt: isoDate,
});

export const Review = z.object({
  unitId: z.string(),
  version: z.number().int(),
  stage: ReviewStage,
  requestedBy: z.string(),
  decidedBy: z.string().nullable(),
  decision: z.enum(["approved", "changes_requested", "rejected"]).nullable(),
  comment: z.string(),
  attestation: z.boolean(),
  decidedAt: isoDate.nullable(),
});

/** What drift did to one affected unit (spec 7.13). */
export const DriftOutcomeKind = z.enum([
  "proposed",
  "translation_proposed",
  "suggested",
  "source_changed",
  "not_drafted",
  "ignored",
]);
export const DriftOutcome = z.object({
  unitId: z.string(),
  language: Language,
  title: z.string(),
  kind: DriftOutcomeKind,
  /** Serving state right after drift: stale for a published unit, null when nothing is served. */
  servingState: z.enum(["live", "stale"]).nullable(),
  /** The new working version saved for review, for proposed and translation_proposed. */
  proposedVersion: z.number().int().optional(),
  /** The working version the unit had before drift. */
  previousVersion: z.number().int(),
  /** Why no proposal was saved, for not_drafted and suggested. */
  reason: z
    .enum(["unsubmitted_edits", "work_in_progress", "changed_during_run", "invalid_output", "verbatim_not_found", "incomplete", "upstream", "paused", "limit", "no_english"])
    .optional(),
  /** True when approvals in flight for the version were withdrawn. */
  approvalsWithdrawn: z.boolean().optional(),
  changeSummary: z.string().optional(),
  /** A proposal shown beside unsubmitted edits instead of replacing them. */
  suggestion: z.object({ title: z.string(), summary: z.string(), body: UnitBody }).optional(),
});

export const DriftAlert = z.object({
  sourceId: z.string(),
  fromVersion: z.number().int(),
  toVersion: z.number().int(),
  /** Section ids of the from version whose text changed. */
  changedSections: z.array(z.string()),
  /** Section ids of the to version with no counterpart in the from version. */
  addedSections: z.array(z.string()),
  /** Section ids of the from version with no counterpart in the to version. */
  removedSections: z.array(z.string()),
  affectedUnitIds: z.array(z.string()),
  proposedUnitVersions: z.array(z.object({ unitId: z.string(), proposedVersion: z.number().int() })),
  outcomes: z.array(DriftOutcome),
  status: z.enum(["open", "resolved", "dismissed"]),
  /** running while a run holds the lease, complete when every affected unit is handled, failed when ingest failed. */
  phase: z.enum(["running", "complete", "failed"]),
  /** Model calls this run made (generate and embed requests), bounded per run. */
  aiCalls: z.number().int(),
  jobId: z.string().nullable(),
  lease: z.object({ token: z.string(), at: isoDate }).nullable(),
  createdAt: isoDate,
  createdBy: z.string(),
  completedAt: isoDate.nullable(),
});

export const AuditEvent = z.object({
  actorId: z.string(),
  actorRole: z.string(),
  action: z.string(),
  targetType: z.string(),
  targetId: z.string(),
  before: z.unknown(),
  after: z.unknown(),
  at: isoDate,
});

// Traces and evals (spec 9.6, 7.17)
export const TraceStep = z.object({
  name: z.string(),
  startedAt: isoDate,
  ms: z.number(),
  status: z.enum(["ok", "blocked", "abstain", "error"]),
  detail: z.string(),
  scores: z.record(z.string(), z.number()).optional(),
  unitIds: z.array(z.string()).optional(),
});

export const Trace = z.object({
  traceId: z.string(),
  workspaceId: z.string(),
  channel: z.string(),
  persona: z.string(),
  question: z.string(),
  language: z.string(),
  kb: z.string(),
  steps: z.array(TraceStep),
  decision: z.enum(["answered", "abstained"]),
  reason: z.string().optional(),
  tokens: z.number(),
  estCostUsd: z.number(),
  // Added by the answer orchestrator (spec 7.11a, 7.16): versions, model, risk, cited units and timing.
  createdAt: isoDate.optional(),
  totalMs: z.number().optional(),
  tokensIn: z.number().optional(),
  tokensOut: z.number().optional(),
  versions: z.record(z.string(), z.string()).optional(),
  model: z.string().optional(),
  risk: z
    .object({ tier: RiskTier, category: z.string().optional(), decidedBy: z.string(), expedited: z.boolean() })
    .optional(),
  units: z.array(z.string()).optional(),
  scores: z.record(z.string(), z.number()).optional(),
  /** A trace that came with the seed's sample content (the declined questions in the gaps queue), not an answer given in this workspace. */
  sample: z.boolean().optional(),
});

export const EvalRun = z.object({
  startedAt: isoDate,
  finishedAt: isoDate.nullable(),
  metrics: z.record(z.string(), z.number()),
  cases: z.array(
    z.object({ questionId: z.string(), expected: z.unknown(), actual: z.unknown(), pass: z.boolean(), notes: z.string() }),
  ),
});

export const ApiKey = z.object({
  name: z.string(),
  channel: z.enum(["advocate", "member", "external"]),
  keyHash: z.string(),
  channelConfig: z.record(z.string(), z.unknown()),
  createdAt: isoDate,
  revoked: z.boolean(),
  /** `admin` keys may also read traces (spec 7.14); only advocate channel keys can have it. */
  access: z.enum(["standard", "admin"]).optional(),
  createdBy: z.string().optional(),
  revokedAt: isoDate.optional(),
});

export const Thresholds = z.object({
  retrievalMin: z.number(),
  groundingMin: z.number(),
  duplicateCosine: z.number(),
  nearDuplicateCosine: z.number(),
  classificationMinConfidence: z.number(),
});

// High risk query handling (7.17a)
export const RiskPolicy = z.object({
  tiers: z.record(z.string(), z.unknown()),
  rules: z.array(
    z.object({
      tier: RiskTier,
      category: z.string(),
      language: Language,
      phrases: z.array(z.string()),
      /**
       * Phrases that match only when they are the whole message (ignoring "please" and the like), for a word such
       * as "human" or "agent" that also has other senses inside a longer question ("human insulin").
       */
      wholeMessages: z.array(z.string()).optional(),
      /**
       * Word combinations: the rule matches when one alternative from every group appears within `window` words
       * (in any order). `unlessFollowedBy` lists words or phrases that, starting within the next two words
       * after the match, mean another sense (for example "forms" in "I passed out my forms").
       */
      combinations: z
        .array(
          z.object({
            groups: z.array(z.array(z.string()).min(1)).min(2).max(4),
            window: z.number().int().min(1).max(20).optional(),
            unlessFollowedBy: z.array(z.string()).optional(),
          }),
        )
        .optional(),
    }),
  ),
  categoryMap: z.record(
    z.string(),
    z.object({
      scriptUnitId: z.string(),
      taskUnitId: z.string().optional(),
      routeTo: z.string(),
      expeditedPhrases: z.array(z.string()).optional(),
    }),
  ),
  status: z.enum(["draft", "in_review", "approved", "retired"]),
  approvals: z.array(z.object({ by: z.string(), role: z.string(), at: isoDate })),
});

export const Handoff = z.object({
  traceId: z.string(),
  channel: z.string(),
  tier: RiskTier,
  category: z.string(),
  routeTo: z.string(),
  expedited: z.boolean(),
  createdAt: isoDate,
});

export const Gap = z.object({
  questionScrubbed: z.string(),
  kb: Kb,
  count: z.number().int(),
  firstSeen: isoDate,
  lastSeen: isoDate,
  traceIds: z.array(z.string()),
  draftUnitId: z.string().optional(),
  // Added by the gaps queue (Task 18): grouping is within one knowledge base and language, by the question's
  // embedding; the draft records whether it is a candidate answer or a note that no source covers the question.
  language: Language.optional(),
  embedding: Embedding.optional(),
  draftKind: z.enum(["answer", "note"]).optional(),
  /** Held while a draft is being written, so a second click waits instead of drafting twice. */
  drafting: z.object({ token: z.string(), at: isoDate }).nullable().optional(),
});

// Ingest progress (spec 7.4a)
export const StepName = z.enum([
  "received",
  "text_extracted",
  "duplicate_file",
  "security_screen",
  "phi_scrub",
  "diagnosis",
  "sections",
  "units_extracted",
  "readiness_checks",
  "result",
]);

export const IngestJob = z.object({
  id: z.string(),
  fileName: z.string(),
  sourceId: z.string().optional(),
  steps: z.array(
    z.object({
      name: StepName,
      status: z.enum(["pending", "running", "passed", "warning", "stopped"]),
      detail: z.string().optional(),
    }),
  ),
  status: z.enum(["pending", "running", "passed", "warning", "stopped"]),
});

export type Kb = z.infer<typeof Kb>;
export type Section = z.infer<typeof Section>;
export type Source = z.infer<typeof Source>;
export type SourceVersion = z.infer<typeof SourceVersion>;
export type ArticleBody = z.infer<typeof ArticleBody>;
export type TaskBody = z.infer<typeof TaskBody>;
export type ScriptBody = z.infer<typeof ScriptBody>;
export type UnitBody = z.infer<typeof UnitBody>;
export type Unit = z.infer<typeof Unit>;
export type UnitVersion = z.infer<typeof UnitVersion>;
export type Intent = z.infer<typeof Intent>;
export type Edge = z.infer<typeof Edge>;
export type CheckResult = z.infer<typeof CheckResult>;
export type CheckRun = z.infer<typeof CheckRun>;
export type Review = z.infer<typeof Review>;
export type DriftAlert = z.infer<typeof DriftAlert>;
export type DriftOutcome = z.infer<typeof DriftOutcome>;
export type SourceChange = z.infer<typeof SourceChange>;
export type AuditEvent = z.infer<typeof AuditEvent>;
export type Trace = z.infer<typeof Trace>;
export type TraceStep = z.infer<typeof TraceStep>;
export type EvalRun = z.infer<typeof EvalRun>;
export type ApiKey = z.infer<typeof ApiKey>;
export type Thresholds = z.infer<typeof Thresholds>;
export type RiskPolicy = z.infer<typeof RiskPolicy>;
export type Handoff = z.infer<typeof Handoff>;
export type Gap = z.infer<typeof Gap>;
export type StepName = z.infer<typeof StepName>;
export type IngestJob = z.infer<typeof IngestJob>;
