/**
 * User facing copy for drift: the Document changes screens, the simulate route and drift notices.
 * Rule: sentence case, action first, calm and plain, never a hyphen, en dash or em dash.
 */
import type { DriftOutcome } from "@/lib/domain/schemas";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Errors and step notes from the drift logic and its route. */
export const DRIFT_COPY = {
  noUpdate: "This document has no update to simulate.",
  notFound: "We couldn't find that document.",
  retired: "This document is retired, so it can't change.",
  notReady: "Ingest this document first, then simulate an update.",
  busy: "This document is being ingested. Try again when it finishes.",
  inProgress: "This update is already being applied. Refresh in a moment to see it.",
  ingestFailed: "The new version couldn't be ingested. Try again in a moment.",
  versionMissing: "A version of this document is missing.",
  ingestNote: "Existing pieces are compared with this version",
  versionSaved: "New version saved. Compare and draft updates in Document changes.",
  versionChecksNote: "Checks run when the change is applied",
  checksNote: "Checks run on each affected unit",
  sourceChanged: "Source changed: review again.",
  translationSummary: "New Spanish translation of the proposed English update.",
  proposalSummary: "Updated to match the new version of the source document.",
  nothingToPreview: "This document has no saved newer version to preview.",
} as const;

export const DRIFT_SCREEN = {
  title: "Document changes",
  description: "See what changed in a source document and which knowledge pieces need an update.",
  simulateTitle: "Compare a new version of a document",
  simulateHelp:
    "Preview what changed, then compare and draft updates for the affected pieces. Members and advocates keep getting the approved version of each piece until its drafted update is approved. Upload the new version with the same file name first; the Rx pricing sample also has an update ready.",
  simulate: "Compare and draft updates",
  preview: "Preview changes",
  previewing: "Loading the preview",
  previewTitle: (from: number, to: number) => `What changes from version ${from} to version ${to}`,
  previewNote: "Nothing changes until you compare and draft updates.",
  previewSections: "Changed sections",
  previewPieces: "Pieces that would be flagged for an update",
  previewNoPieces: "No pieces use the changed sections, so nothing would be flagged.",
  previewPublished: (v: number) => `Published version ${v}`,
  previewNotPublished: "Not published",
  previewClose: "Close preview",
  guideTitle: "How document changes work",
  guideSteps: ["Preview what changed.", "Compare and draft updates.", "Open each drafted piece and submit it for approval."],
  guideOpenChange: "Open the latest change",
  guideHide: "Hide these steps",
  pendingVersion: (from: number, to: number) => `Version ${to} is saved. The pieces were built from version ${from}.`,
  sampleUpdate: "A sample update is ready to load and compare.",
  simulating: "Comparing and drafting updates",
  simulated: "Updates drafted. Open the change to review the affected pieces.",
  alreadyApplied: "This version was already compared. Open the change to see it.",
  openChange: "Open the change",
  noSimulation: "No document has a newer version to compare. Upload a new version of a document with the same file name to see it here.",
  simulateRole: "A Knowledge Author or Platform Admin can compare a new version and draft updates.",
  alertsTitle: "Changes",
  empty: "No document changes yet. When a source document changes, the affected pieces appear here.",
  columns: {
    source: "Document",
    versions: "Versions",
    affected: "Affected pieces",
    waiting: "Still to publish",
    status: "Status",
    detected: "Detected",
  },
  versions: (from: number, to: number) => `Version ${from} to ${to}`,
  waitingRoles: { author: "author", peer: "peer reviewer", legal: "Legal approver", clinical: "Clinical approver" },
  waitingFor: (role: string) => `Waiting for ${role}`,
  waitingForPeople: (role: string, names: string[]) => `Waiting for ${role} (${names.join(", ")})`,
  readyToPublish: "Ready to publish",
  withRole: (n: number, role: string) => `${n} with ${role}`,
  readyCount: (n: number) => `${n} ready to publish`,
  waitingDone: "Done",
  statusOpen: "Open",
  statusResolved: "Resolved",
  statusRunning: "Comparing",
  statusFailed: "Not finished",
  // Detail
  detailTitle: (source: string) => `Change to ${source}`,
  detailDescription: (from: number, to: number, when: string) => `Version ${from} to version ${to}, detected ${when}`,
  summaryTitle: "Summary",
  summary: {
    changed: (n: number) => plural(n, "section changed", "sections changed"),
    added: (n: number) => plural(n, "section added", "sections added"),
    removed: (n: number) => plural(n, "section removed", "sections removed"),
    affected: (n: number) => plural(n, "piece affected", "pieces affected"),
    aiCalls: (n: number) => `${plural(n, "AI call", "AI calls")} used`,
  },
  servingNote:
    "Stale pieces keep answering from their last approved version until the update is approved and published. Advocates see Update pending review; members see no change.",
  runningNote: "This version is still being compared. Refresh in a moment.",
  failedNote: "This comparison didn't finish. Select Compare and draft updates again to continue where it stopped.",
  diffTitle: "Source changes, side by side",
  diffHelp: "Each changed section shows the old version on the left and the new version on the right.",
  diffNone: "No section text changed.",
  before: (v: number) => `Version ${v}`,
  after: (v: number) => `Version ${v}`,
  sectionChanged: "Changed",
  sectionAdded: "Added section",
  sectionRemoved: "Removed section",
  removedLegend: "Removed",
  addedLegend: "Added",
  diffLegend: "Removed words are struck through and marked Removed. Added words are underlined and marked Added.",
  unitsTitle: "Affected pieces",
  unitsEmpty: "No knowledge pieces use the changed sections.",
  unitColumns: {
    unit: "Piece",
    language: "Language",
    serving: "Serving",
    working: "Working copy",
    outcome: "What happened",
    action: "Next step",
  },
  nothingServed: "Not published",
  openUnit: "Open piece",
  openReview: "Open review",
  submitHint: "Open the piece and submit the update for review.",
  proposalsTitle: "Proposed updates",
  proposalsEmpty: "No proposed updates in this change.",
  proposalFor: (title: string) => `Proposed update: ${title}`,
  suggestionFor: (title: string) => `Suggested update: ${title}`,
  publishedVersion: (v: number) => `Published version ${v}`,
  proposedVersion: (v: number) => `Proposed version ${v}`,
  workingCopy: (v: number) => `Your working copy, version ${v}`,
  suggested: "Suggested update",
  changeSummary: "What changed",
  proposalReplaced: "A newer version has been saved since this proposal.",
} as const;

/** What happened to each affected unit, in plain words. */
export function outcomeText(o: Pick<DriftOutcome, "kind" | "reason" | "proposedVersion" | "approvalsWithdrawn">): string {
  switch (o.kind) {
    case "proposed":
      return `Marked stale. Update proposed as version ${o.proposedVersion}.`;
    case "translation_proposed":
      return `Marked stale. New Spanish translation proposed as version ${o.proposedVersion}.`;
    case "suggested":
      if (o.reason === "changed_during_run") {
        return "Marked stale. The unit changed while the update was drafted, so the update is shown as a suggestion.";
      }
      if (o.reason === "work_in_progress") {
        return "Marked stale. A newer version is in review or approved, so the update is shown as a suggestion beside it.";
      }
      return "Marked stale. The working copy has unsubmitted edits, so the update is shown as a suggestion beside them.";
    case "source_changed":
      return o.approvalsWithdrawn
        ? "Not published yet. Marked Source changed, checks ran again and approvals in progress were withdrawn."
        : "Not published yet. Marked Source changed and checks ran again.";
    case "ignored":
      return "Retired, so nothing changed. Its sources live on the unit that replaced it.";
    case "not_drafted":
      return `Marked stale. ${NOT_DRAFTED[o.reason ?? "invalid_output"] ?? NOT_DRAFTED.invalid_output}`;
  }
}

const NOT_DRAFTED: Record<string, string> = {
  invalid_output: "No update could be drafted. Edit the unit to match the new source.",
  verbatim_not_found: "The drafted script wording was not found word for word in the new source, so it was not saved. Edit the unit to match the new source.",
  incomplete: "The drafted update was incomplete, so it was not saved. Edit the unit to match the new source.",
  upstream: "The AI service was unavailable, so no update was drafted. Edit the unit to match the new source.",
  paused: "Today's AI limit was reached, so no update was drafted. Edit the unit to match the new source.",
  limit: "This change affects many units, so no update was drafted for this one. Edit the unit to match the new source.",
  no_english: "A new translation is proposed once the English update is ready to translate. Until then, edit the unit to match the new source.",
};

/** Notices on the unit editor for a unit touched by drift. */
export const DRIFT_NOTICE = {
  stale: (v: number) =>
    `Review the proposed update for the changed source document. Channels keep serving published version ${v} until the update is approved and published.`,
  suggestion: (v: number) =>
    `Compare your edits with the suggested update for the changed source document. Channels keep serving published version ${v} until an update is approved and published.`,
  sourceChanged: "Check this draft against the new version of its source document, then save it.",
  expired: (v: number) =>
    `Set a new review date, then save and submit this unit. Channels keep serving published version ${v} until it is published again.`,
  viewChange: "View the change",
};

/** The document change panel on the review screen, and the publish confirmation. */
export const DRIFT_REVIEW = {
  title: "Document change",
  pending: (source: string, from: number, to: number) =>
    `The source document ${source} changed from version ${from} to version ${to}. Check that this version reflects the change before you approve it.`,
  proposalHere: "This version includes the update drafted for the change. Publishing it clears the stale flag.",
  suggestionTitle: "Suggested update beside this version",
  workingCopy: (v: number) => `Version ${v}, in this review`,
  suggested: "Suggested update",
  publishHelp:
    "All required approvals are in. Publishing serves this version in every channel. The unit stays marked Stale, and advocates keep seeing Update pending review, until someone confirms it reflects the document change.",
  confirmLabel: "This reflects the document change",
  confirmHelp: "Confirm only if this version matches the new source. Without it, the unit publishes and stays marked Stale.",
  sourceChangedDraft: "The source document changed after this unit was drafted. Check it against the new version.",
  viewChange: "View the change",
};
