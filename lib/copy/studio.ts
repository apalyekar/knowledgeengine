/**
 * User facing copy for the Studio screens: ingest, sources, units, review and library.
 * Rule: sentence case, action first, calm and plain, never a hyphen, en dash or em dash.
 */
import type { Kb } from "@/lib/domain/schemas";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Why a disclaimer from a removed document keeps serving, and what makes it stop. */
const removalHeldNote = (held: number) =>
  `${plural(held, "disclaimer stays", "disclaimers stay")} published, because pieces that keep serving require ${held === 1 ? "it" : "them"}, so their answers never go out without ${held === 1 ? "it" : "them"}. To stop using ${held === 1 ? "it" : "them"}, retire those pieces or take ${held === 1 ? "it" : "them"} offline.`;

/** "a", "a and b", "a, b and c". */
function listJoin(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

export const KB_LABELS: Record<Kb, string> = {
  pharmacy: "Pharmacy",
  member_services: "Member Services",
};

export const TYPE_LABELS = {
  article: "Article",
  task: "Task",
  script: "Script",
} as const;

export const CLASS_LABELS = {
  none: "Standard",
  legal: "Legal",
  clinical: "Clinical",
} as const;

export const LANGUAGE_LABELS = {
  en: "English",
  es: "Spanish",
} as const;

export const UNIT_BADGES = {
  draft: "Draft",
  changesRequested: "Changes requested",
  inReview: "In review",
  awaitingLegal: "Awaiting legal",
  awaitingClinical: "Awaiting clinical",
  approved: "Approved",
  live: "Live",
  stale: "Stale",
  retired: "Retired",
  merged: "Merged",
  offline: "Offline",
} as const;

export const SOURCE_BADGES = {
  ingesting: "Ingesting",
  needs_attention: "Needs attention",
  ready: "Ready",
  retired: "Removed",
} as const;

export const STUDIO_COMMON = {
  untitled: "Untitled",
  showcaseNote: "You are viewing the shared demo, so editing is turned off. Everything else works as usual.",
  aiDraft: "AI draft",
  aiDraftTooltip: "Drafted by AI from the source. A person reviews it before anything is published.",
  aiTranslated: "AI translation",
  aiTranslatedTooltip: "Translated by AI from the English unit. A person reviews it before anything is published.",
  version: (n: number) => `v${n}`,
  versionLong: (n: number) => `Version ${n}`,
  unknownPerson: "System",
  noDate: "Not set",
  open: "Open",
  view: "View",
  retry: "Try again",
  saving: "Saving",
  working: "Working",
  loadFailed: "We couldn't load this. Refresh the page to try again.",
  requestFailed: "Something went wrong. Try again.",
  notFoundTitle: "Not found",
  notFound: "We couldn't find this item. Go back and choose another.",
  backTo: (label: string) => `Back to ${label}`,
} as const;

export const INGEST_SCREEN = {
  title: "Upload documents",
  description: "Add source documents. Each file is checked and turned into draft units for review.",
  kbLabel: "Knowledge base",
  sorLabel: "Source of record (optional)",
  sorHelp: "The document's ID in your policy library, for example RX PRC 014. If you leave it blank, you'll be asked to add it before the pieces can be approved.",
  sorPlaceholder: "Reference in the system of record",
  dropTitle: "Drop files here",
  dropRegionLabel: "Drop files to ingest",
  browseFiles: "Browse files",
  browseFolder: "Browse folder",
  comingSoon: "Coming soon",
  folderTooltip: "Folder upload is on the roadmap. For now, select several files at once.",
  accepted: ".txt .md .docx .pdf, up to 10 files, 5 MB each",
  madeUp: "Use made up content only. Personal information is masked automatically, but please don't upload real records.",
  samplesLabel: "Or start with a sample",
  samples: {
    rx: { label: "Rx pricing", reference: "RX PRC 014" },
    refill: { label: "Refill procedure", reference: "RX REF 007" },
    scripts: { label: "Call scripts", reference: "MS SCR 002" },
    vendorFaq: { label: "Vendor FAQ", reference: "VND FAQ 003" },
  },
  skippedTitle: "Some files were not added",
  skipped: {
    unsupported: "This file type isn't supported. Use .txt, .md, .docx or .pdf.",
    oversize: "This file is over the 5 MB limit.",
    overLimit: "Upload this in another batch. Each upload takes up to 10 files.",
  },
  dismiss: "Dismiss",
  queueTitle: "Recent ingests",
  queueEmpty: "Choose files or a sample to start. Progress for each file appears here.",
  queued: "Queued",
  sendFailed: "Not sent",
  sendFailedHelp: "Check your connection, then try again. We couldn't send this file.",
  retry: "Try again",
  notStarted: "Not started. Add the file again to ingest it.",
  connectionLost: "The live view paused. Showing saved progress instead.",
  resume: "Resume",
  resumeHelp: "This ingest stopped before it finished. Resume it from the last saved step.",
  viewSource: "View source",
  securityNextAuthor: "Stopped. Remove the passage from the file and upload it again, or ask an admin to review and continue.",
  securityNextAdmin: "Stopped. Review the finding, then continue with a reason or ask the author to remove the passage.",
  overrideLabel: "Reason for continuing",
  overrideHelp: "Your reason is saved in the audit log.",
  overrideSubmit: "Continue ingest",
  overrideRequired: "Add a reason for continuing.",
  scannedNext: "Upload a text based version of this PDF.",
  stoppedNext: "Fix the file and upload it again.",
  duplicateNext: "Nothing more to do. This version is already in Documents.",
  checksLabel: "Readiness checks",
  fileStatus: {
    pending: "Waiting",
    running: "In progress",
    passed: "Ready for review",
    warning: "Needs attention",
    stopped: "Stopped",
  },
  stepStatus: {
    pending: "Pending",
    running: "Running",
    passed: "Passed",
    warning: "Warning",
    stopped: "Stopped",
  },
} as const;

export const SOURCES_SCREEN = {
  title: "Documents",
  description: "Review the documents behind your knowledge units and their readiness checks.",
  ingestAction: "Upload documents",
  empty: "Upload a document to see it here.",
  columns: {
    title: "Source",
    kb: "Knowledge base",
    version: "Version",
    status: "Status",
    checks: "Checks",
    updated: "Updated",
  },
  checkSummary: (fails: number, warns: number) =>
    fails ? `${fails} failing${warns ? `, ${plural(warns, "warning", "warnings")}` : ""}` : warns ? plural(warns, "warning", "warnings") : "All passing",
  noUnitsYet: "No units yet",
  showRemoved: "Show removed documents",
  hideRemoved: "Hide removed documents",
  removeTitle: "Remove document",
  removeIntro: "Remove this document when it should no longer be used. Its pieces are retired, not deleted.",
  removeAction: "Remove document",
  removeDialogTitle: (title: string) => `Remove ${title}`,
  /**
   * Strictly what happens: how many pieces are retired and kept, that drafts were never served, and which
   * disclaimers stay published because pieces that keep serving require them.
   */
  removeDialogBody: (retire: number, keep: number, drafts: number, held = 0) => {
    const served = retire - drafts;
    return [
      retire
        ? `${plural(retire, "piece", "pieces")} that come only from this document will be retired.`
        : "No piece comes only from this document, so none will be retired.",
      keep ? `${plural(keep, "piece", "pieces")} that also come from other documents will be kept and keep serving, without this document.` : "",
      drafts ? `${plural(drafts, "of them is a draft", "of them are drafts")} not yet published, so ${drafts === 1 ? "it is" : "they are"} withdrawn.` : "",
      served ? (keep || drafts ? "Answers stop using the retired published pieces right away." : "Answers stop using these pieces right away.") : "",
      held ? removalHeldNote(held) : "",
      "The history is kept.",
    ]
      .filter(Boolean)
      .join(" ");
  },
  removeBusy: "This document is being uploaded. Remove it once the upload finishes.",
  removeConfirm: "Remove document",
  removeCancel: "Keep document",
  removing: "Removing",
  removed: "Document removed. Answers no longer use its pieces.",
  removedNote: "This document was removed. Its pieces are retired and answers no longer use them. The history is kept.",
  /** After a removal that kept disclaimers serving because other pieces require them. */
  removedNoteHeld: (held: number) =>
    `This document was removed. Its other pieces are retired and answers no longer use them. ${removalHeldNote(held)} The history is kept.`,
  diagnosisTitle: "Diagnosis",
  docType: "Document type",
  quality: "Quality",
  qualityLabels: { good: "Good", fair: "Fair", poor: "Poor" },
  issues: "Issues",
  noIssues: "No issues found",
  sourceOfRecord: "Source of record",
  noSourceOfRecord: "Not set. Add a reference when you ingest the next version.",
  readinessTitle: "Readiness",
  readinessEmpty: "Checks run once units are extracted.",
  masked: (n: number) => (n === 0 ? "Nothing masked" : `${n} masked`),
  failing: (n: number) => `${plural(n, "unit", "units")} failing`,
  warning: (n: number) => `${plural(n, "unit", "units")} to review`,
  allPass: "Passing",
  textTitle: "Source text (scrubbed)",
  textHelp: "Highlighted sections were turned into units. Select a unit to open it.",
  textEmpty: "No scrubbed text yet. The ingest stopped before personal information was masked.",
  unitsTitle: "Extracted units",
  unitsEmpty: "No units were extracted from this source.",
  spanishStatus: (label: string) => `Spanish variant: ${label}`,
  failingCheck: (label: string) => `Failing: ${label}`,
  warningCheck: (label: string) => `To review: ${label}`,
  sectionUnits: "Units from this section",
  spanishPrefix: "Spanish variant",
  possibleDuplicate: (title: string, pct: number) => `Possible duplicate of ${title}, ${pct}% similar`,
  factsDiffer: (title: string, pct: number) => `Facts differ from ${title}, ${pct}% similar`,
  issueMarker: "Needs attention",
  attentionTitle: "Needs your attention",
  attentionLabel: "Issues to act on",
  nextStep: "Merge or keep both, fix any failing checks, then submit for approval. Pieces reach Approvals only after you submit them.",
  /** One row per issue: what to do first, then why. */
  attention: {
    merge: (title: string, pct: number) => `Merge or keep both. This looks like a duplicate of ${title}, ${pct}% similar.`,
    legalScript: (title: string, pct: number) => `Legal chooses which script to keep. This looks like a duplicate of ${title}, ${pct}% similar.`,
    legalMerge: (title: string, pct: number) => `Legal decides this merge. This looks like a duplicate of ${title}, ${pct}% similar.`,
    clinicalMerge: (title: string, pct: number) => `Clinical decides this merge. This looks like a duplicate of ${title}, ${pct}% similar.`,
    authorMerge: (title: string, pct: number) => `The author decides this merge. This looks like a duplicate of ${title}, ${pct}% similar.`,
    conflict: (title: string, pct: number) =>
      `Legal or Clinical chooses which source is right before either piece can publish. The facts differ from ${title}, ${pct}% similar.`,
    failing: (label: string, detail: string) => `Fix the ${label} check. ${detail}`,
    warning: (label: string, detail: string) => `Review the ${label} check. ${detail}`,
    spanish: (title: string) => `${title} (Spanish)`,
  },
  reviewMerge: "Review merge",
  viewPair: "View the pair",
  reviewConflict: "Review conflict",
  openChecks: "Open checks",
  openUnit: "Open piece",
  filterNote: (label: string) => `Showing pieces with ${label} to review.`,
  showAll: "Show all pieces",
  filterBy: (label: string) => `Show pieces with ${label} to review`,
} as const;

/** The unit editor, reached from the Knowledge library (owner decision 2026-11-30: no separate list screen). */
export const UNITS_SCREEN = {
  title: "Editor",
} as const;

export const EDITOR = {
  titleLabel: "Title",
  titleCount: (used: number, max: number) => `${used} of ${max} characters`,
  summaryLabel: "Summary",
  reviewByLabel: "Review by",
  reviewByHelp:
    "Choose the day this unit is checked again, today or later. Dates end at midnight Central Time and apply to its language versions too. An earlier date applies at once; a later date applies once the new version is published.",
  expiresLabel: "Expiry date",
  expiresHelp:
    "Optional. The unit stops serving on every channel once this day ends, Central Time. Leave it empty for no expiry. Its language versions follow the same dates.",
  reviewTitle: "Review and expiry",
  reviewPolicy: {
    flag: "When the review date passes, this unit keeps serving and is marked Review overdue.",
    offline: (grace: number) =>
      grace === 0
        ? "When the review date passes, this unit stops serving until a renewed version is published."
        : `When the review date passes, this unit keeps serving for ${grace} days, then stops serving until a renewed version is published.`,
    exempt:
      "This unit is always kept live: safety, handoff and contact pieces keep serving when a date passes, and are marked urgent for review instead.",
    expiry: "Once the expiry date passes, the unit stops serving on every channel.",
  },
  reviewApplies: "Review date that applies now:",
  expiryApplies: "Expiry date that applies now:",
  stopsServing: "Stops serving on",
  pendingReview: "Renewed review date, waiting for approval and publishing:",
  renew: "Renew review date",
  renewHelp: (months: number) =>
    `Sets the review date to ${months} months from today, the default for this type, and saves a new version to submit for approval.`,
  renewBlocked: "Move the expiry date later first: a renewed review date has to come before it.",
  renewSummary: "Review date renewed.",
  renewed: "Review date renewed. Submit the new version for approval to make it apply.",
  changeSummaryLabel: "What changed",
  changeSummaryHelp: "Optional. Shown in the version history.",
  save: "Save draft",
  runChecks: "Run checks",
  submit: "Submit for review",
  saved: "Draft saved. Checks ran again.",
  checksRan: "Checks ran.",
  submitted: "Submitted for review.",
  readOnly: "You can view this unit. Only a Knowledge Author can edit it.",
  openReview: "Open review",
  retiredNote: "This unit is retired and can't be changed.",
  submitReasons: {
    unsaved: "Save your changes before submitting.",
    failing: "Fix the failing checks before submitting.",
    noChecks: "Run the checks before submitting.",
    status: "Only a draft or a unit with requested changes can be submitted.",
  },
  // Intent tags
  intentsTitle: "Intent tags",
  intentsHelp: "Suggested by AI during extraction. Keep them, remove one or add another, then save the draft.",
  intentsHelpReadOnly: "Suggested by AI during extraction.",
  intentsEmpty: "No intents yet. Add at least one so the classification check can pass.",
  addIntentLabel: "Add an intent",
  chooseIntent: "Choose an intent",
  addIntent: "Add intent",
  removeIntent: (label: string) => `Remove intent: ${label}`,
  // Article
  sectionsTitle: "Sections",
  sectionHeading: (n: number) => `Section ${n} heading`,
  sectionText: (n: number) => `Section ${n} text`,
  sectionTextHelp: "Markdown is supported.",
  addSection: "Add section",
  removeSection: (n: number) => `Remove section ${n}`,
  // Task
  triggerLabel: "Trigger",
  triggerHelp: "When an advocate should use this task.",
  inputsTitle: "Inputs",
  inputName: (n: number) => `Input ${n} name`,
  inputDescription: (n: number) => `Input ${n} description`,
  addInput: "Add input",
  removeInput: (n: number) => `Remove input ${n}`,
  stepsTitle: "Steps",
  stepLabel: (id: string) => `Step ${id}`,
  stepKind: (id: string) => `Step ${id} kind`,
  stepText: (id: string) => `Step ${id} text`,
  stepSystem: (id: string) => `Step ${id} system`,
  stepSystemPlaceholder: "System used, if any",
  stepNext: (id: string) => `Step ${id} next step`,
  nextNone: "Continue in order",
  addStep: "Add step",
  removeStep: (id: string) => `Remove step ${id}`,
  moveUp: (id: string) => `Move step ${id} up`,
  moveDown: (id: string) => `Move step ${id} down`,
  branchesTitle: "Branches",
  branchCondition: (id: string, n: number) => `Step ${id} branch ${n} condition`,
  branchNext: (id: string, n: number) => `Step ${id} branch ${n} goes to`,
  addBranch: "Add branch",
  removeBranch: (id: string, n: number) => `Remove branch ${n} of step ${id}`,
  chooseStep: "Choose a step",
  stepKinds: {
    instruction: "Instruction",
    input: "Input",
    lookup: "Lookup",
    decision: "Decision",
    subtask: "Subtask",
    escalate: "Escalate",
  },
  flowTitle: "Flow preview",
  flowEmpty: "Add a step to see the flow.",
  flowGoesTo: (target: string) => `Goes to ${target}`,
  flowIf: (condition: string) => `If ${condition}`,
  // Script
  usageLabel: "Used for",
  usages: { opening: "Opening", closing: "Closing", disclaimer: "Disclaimer" },
  linesTitle: "Lines",
  lineLabel: (n: number) => `Line ${n}`,
  verbatim: "Verbatim (Legal)",
  /** Notes on script lines, built from the unit's real state and approval path so they are always true. */
  verbatimNote: (o: {
    mode: "draft" | "locked" | "readOnly" | "unlocked";
    status: "draft" | "in_review" | "changes_requested" | "approved" | "retired";
    approvers: string[];
    publishedVersion: number | null;
  }) => {
    const who = listJoin(o.approvers);
    const serving = o.publishedVersion
      ? `Channels keep serving version ${o.publishedVersion} until a new version is approved and published.`
      : "Nothing from this unit is served until a version is approved and published.";
    if (o.mode === "draft") return `Read exactly as written. Changed lines need approval from ${who} before they are published.`;
    if (o.mode === "unlocked") return `Saving starts a new draft version. Changed lines need approval again from ${who}. ${serving}`;
    if (o.status === "retired") return "This piece is retired, so its lines are not served and cannot be changed.";
    if (o.status === "draft" || o.status === "changes_requested") {
      return `This version is a draft that only the Author can change. Its lines need approval from ${who} before they are published. ${serving}`;
    }
    const locked = o.status === "in_review"
      ? "This version is waiting for approval, so its lines are locked."
      : "These lines are approved wording, so they are locked.";
    const next = o.mode === "locked" ? "To change them, start a new draft." : "Only the Author can start a new draft to change them.";
    return `${locked} ${next} ${serving}`;
  },
  approverNames: { peer: "a reviewer", legal: "Legal", clinical: "Clinical" },
  startDraft: "Edit to start a new draft",
  cancelDraft: "Keep the approved lines",
  addLine: "Add line",
  removeLine: (n: number) => `Remove line ${n}`,
} as const;

export const SIDE_PANEL = {
  label: "Unit details",
  checksTitle: "Readiness checks",
  checksEmpty: "Checks haven't run on this version yet. Select Run checks.",
  checksRan: "Last run",
  checkStatus: { pass: "Passed", warn: "Warning", fail: "Failing" },
  linkedSources: "Linked sources",
  reviewMerge: "Review merge",
  compareTitle: "Side by side",
  thisUnit: "This unit",
  otherUnit: (title: string) => `Similar unit: ${title}`,
  aiTitle: "Why the AI chose this",
  aiLabel: "AI explanation",
  aiLabelTooltip: "The AI's reasons for drafting and tagging this unit. The status badge shows whether it is approved.",
  confidence: (pct: number) => `AI confidence ${pct}%`,
  intentsTitle: "Intent tags",
  intentsEmpty: "No intents assigned yet.",
  intentsNote: "Suggested by AI during extraction. The Author keeps or changes them in the editor.",
  versionsTitle: "Versions",
  versionsEmpty: "No earlier versions yet.",
  current: "Current",
  publishedTag: "Published",
  compare: (n: number) => `Compare version ${n} with current`,
  hideCompare: "Hide comparison",
  noChangeSummary: "No change note",
  edgesTitle: "Linked units",
  edgesEmpty: "No linked units.",
  edgeLabels: {
    explains: "Explains",
    uses: "Uses",
    requires_disclaimer: "Requires disclaimer",
    escalates_to: "Escalates to",
    duplicate_of: "Duplicate of",
    variant_of: "Variant of",
  },
  edgeIncoming: {
    explains: "Explained by",
    uses: "Used by",
    requires_disclaimer: "Disclaimer for",
    escalates_to: "Escalation from",
    duplicate_of: "Canonical for",
    variant_of: "Has variant",
  },
  spanishTitle: "Spanish variant",
  spanishNone: "No Spanish variant yet. English can publish first.",
  spanishCurrent: (v: number) => `Tracks version ${v}. Up to date.`,
  spanishBehind: (es: number, en: number) => `Tracks version ${es}. English is at version ${en}.`,
  englishTitle: "English original",
  englishNone: "No English original is linked.",
  activityTitle: "Activity",
  activityEmpty: "No activity yet.",
  historyTitle: "History",
  historyEmpty: "No history yet.",
  historyStatus: { current: "Current draft", published: "Published", previous: "Previous" },
  otherActivity: "Other activity",
  sourcesTitle: "Source excerpts",
  sourcesEmpty: "No source sections linked.",
} as const;

export const AUDIT_LABELS: Record<string, string> = {
  source_removed: "Document removed",
  unit_taken_offline: "Taken offline",
  unit_back_online: "Back online",
  ingest_started: "Ingest started",
  ingest_completed: "Ingest finished",
  ingest_stopped: "Ingest stopped",
  ingest_override: "Security stop overridden",
  denied: "Action refused",
  unit_submitted: "Submitted for review",
  review_approved: "Approved",
  review_changes_requested: "Changes requested",
  review_rejected: "Rejected",
  unit_published: "Published",
  unit_edited: "Edited",
  units_merged: "Merged",
  conflict_resolved: "Conflict resolved",
  checks_run: "Checks ran",
  demo_state_loaded: "Demo state loaded",
  workspace_reset: "Demo reset",
  drift_applied: "Source update applied",
  unit_marked_stale: "Marked stale",
  unit_update_proposed: "Update proposed",
  unit_source_changed: "Source changed",
  unit_review_expired: "Review date passed",
  unit_review_offline: "Stopped serving: date passed",
  source_change_confirmed: "Document change confirmed",
  gap_drafted: "Drafted from an unanswered question",
  gap_draft_replaced: "Retired: replaced by a new draft",
};

export const DIFF_COPY = {
  added: "Added",
  removed: "Removed",
  legend: "Added text is highlighted in green and underlined. Removed text is highlighted in red and struck through.",
  empty: "No text.",
} as const;

export const REVIEW_SCREEN = {
  title: "Approvals",
  description: "Approve or return the units waiting for your decision.",
  empty: "Nothing is waiting for you. New submissions appear here.",
  columns: {
    title: "Unit",
    type: "Type",
    class: "Class",
    stage: "Stage",
    submittedBy: "Submitted by",
    waiting: "Waiting since",
  },
  readyToPublish: "Ready to publish",
  readyEmpty: "Nothing is waiting to be published.",
  pathTitle: "Approval path",
  pathLabel: "Approval progress",
  stageState: { done: "Done", current: "Current", upcoming: "Upcoming", returned: "Returned" },
  publishStage: "Publish",
  decidedBy: (name: string) => `Approved by ${name}`,
  diffTitle: "Changes since the published version",
  diffNew: "This unit has not been published yet. Showing the full text.",
  diffSame: "No changes since the published version.",
  contentTitle: "Unit",
  checksTitle: "Readiness checks",
  sourceTitle: "Source excerpt",
  decisionTitle: "Your decision",
  decisionLegend: "Decision",
  approve: "Approve",
  requestChanges: "Request changes",
  reject: "Reject",
  commentLabel: "Comment",
  commentHelpOptional: "Optional for an approval.",
  commentHelpRequired: "Required to request changes or reject.",
  commentRequired: "Add a comment to explain this decision.",
  attestation: "I confirm this wording is approved to be read exactly as written",
  attestationRequired: "Confirm the attestation to approve this wording.",
  submitDecision: "Submit decision",
  decided: {
    approved: "Approved.",
    changes_requested: "Changes requested. The author has been notified in the unit history.",
    rejected: "Rejected. The unit is back in draft.",
  },
  notYourStage: (stage: string) => `This unit is waiting for ${stage}. Your role can't decide on this stage.`,
  ownWork: "You submitted this version, so someone else must review it.",
  oneStagePerPerson: "Someone else must decide this stage. You already decided another stage of this version.",
  notInReview: "This unit is not waiting for review.",
  publishTitle: "Publish",
  publish: "Publish",
  published: "Published. Channels now answer from this version.",
  publishHelp:
    "All required approvals are in. Publishing serves this version in every channel. If its review date has passed, it stays marked Stale until someone renews the date.",
  publishWaiting: (stage: string) => `Publishing opens after ${stage}.`,
  publishRole: (who: string) => `The ${who} publishes this unit.`,
  alreadyPublished: "This version is live.",
  mergeTitle: "Possible duplicate",
  mergeIntro: "These units say nearly the same thing. Keep one as the canonical unit. The other is retired and its sources are linked to the one you keep.",
  mergeScriptNote: "This is a script, so Legal chooses the canonical wording.",
  mergeRecommended: "Recommended",
  mergeKeepLegend: "Keep as canonical",
  mergeRationale: "Rationale",
  mergeRationaleHelp: "Required when you keep the unit that is not recommended.",
  mergeRationaleRequired: "Add a rationale for choosing the other wording.",
  merge: "Merge units",
  merged: "Merged. The other unit is retired.",
  mergeNotAllowed: "Your role can't merge these units.",
  conflictTitle: "Conflicting facts",
  conflictIntro: "These units disagree on facts. Choose the unit whose source is authoritative. The other must be updated to match before it can publish.",
  conflictLegend: "Authoritative unit",
  conflictRationale: "Rationale",
  conflictRationaleRequired: "Add a rationale for the source you chose.",
  resolve: "Resolve conflict",
  resolved: "Conflict resolved.",
  resolvedNote: (title: string) => `Resolved: "${title}" is authoritative.`,
  conflictNotAllowed: "Legal or Clinical resolves this conflict.",
  openEditor: "Open in editor",
  englishApproved: "English approved text",
} as const;

/** Review date status pills, in the library and the editor. */
export const REVIEW_BADGES = {
  current: "Current",
  due_soon: "Due soon",
  overdue: "Review overdue",
  urgent: "Urgent review, kept live",
  offline_review: "Offline: review date passed",
  offline_expired: "Offline: expired",
} as const;

export const LIBRARY_SCREEN = {
  title: "Knowledge library",
  description: "Browse knowledge by knowledge base, domain, intent, type and status.",
  filtersLabel: "Filter units",
  searchLabel: "Search",
  searchPlaceholder: "Search titles and text",
  kbLabel: "Knowledge base",
  domainLabel: "Domain",
  intentLabel: "Intent",
  typeLabel: "Type",
  statusLabel: "Status",
  any: "Any",
  apply: "Apply filters",
  clear: "Clear filters",
  statusOptions: {
    published: "Published",
    live: "Live",
    stale: "Stale",
    draft: "Draft",
    in_review: "In review",
    changes_requested: "Changes requested",
    approved: "Approved",
    retired: "Retired",
    all: "All states",
  },
  results: (n: number) => plural(n, "unit", "units"),
  resultsFor: (n: number, q: string) => `${plural(n, "unit", "units")} for "${q}"`,
  empty: "No units match these filters. Clear the filters to see everything.",
  columns: {
    actions: "Editor",
    title: "Unit",
    type: "Type",
    kb: "Knowledge base",
    domain: "Domain",
    version: "Version",
    status: "Status",
    review: "Next review",
  },
  reviewLabel: "Review date",
  reviewOptions: {
    due_soon: "Due soon",
    overdue: "Review overdue",
    offline_review: "Offline: review date passed",
    offline_expired: "Offline: expired",
  },
  publishedVersion: (n: number) => `Version ${n}, published`,
  notPublished: "Not published yet. Showing the working copy.",
  sourceOfRecord: "Source of record",
} as const;
