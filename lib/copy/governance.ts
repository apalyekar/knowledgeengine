/** User facing copy for review, publishing, merging and conflicts. No hyphens or dashes. */
export const GOVERNANCE_COPY = {
  badRequest: "This request is not valid.",
  notFound: "We couldn't find that unit.",
  notAllowed: "Your role does not include this action.",
  failingChecks: "Fix the failing checks before submitting.",
  notSubmittable: "Only a draft or a unit with requested changes can be submitted.",
  notInReview: "This unit is not waiting for review.",
  alreadyDecided: (name: string) => `This was already decided by ${name}.`,
  someoneElse: "another reviewer",
  ownWork: "Someone other than the author must review this version.",
  oneStagePerPerson: "Someone else must decide this stage. You already decided another stage of this version.",
  commentRequired: "Add a comment to explain this decision.",
  attestationRequired: "Confirm the attestation to approve this wording.",
  attestation: "I confirm this wording is approved to be read exactly as written",
  notApproved: "Publish after all required approvals are in.",
  alreadyPublished: "This version is already published.",
  conflict: "Resolve the conflicting source before publishing.",
  conflictOtherChosen: "The other source was chosen. Update this unit to match it before publishing.",
  hashMismatch: "The script wording changed after Legal approval. Send it for review again.",
  changed: "This unit changed while you were working. Reload and try again.",
  retired: "This unit is retired and can't be changed.",
  invalidEdit: "Check the edit. Some fields are missing or not valid.",
  titleTooLong: (max: number) => `Shorten the title to ${max} characters or fewer.`,
  emptyEdit: "Change at least one field.",
  reviewByInvalid: "Choose a review date from today onward, within three years.",
  reviewByAfterExpiry: "Choose a review date before the expiry date.",
  expiresAtInvalid: "Choose an expiry date from today onward, within five years, or leave it empty.",
  expiresAtBeforeReview: "Choose an expiry date after the review date.",
  unknownIntent: "Choose intents from the list.",
  bodyType: "The content must match the unit type.",
  mergeSame: "Choose two different units to merge.",
  mergeMismatch: "Only units of the same type, knowledge base and language can be merged.",
  mergeRetired: "A retired unit can't be merged.",
  mergeNotFlagged: "These units were not flagged as duplicates. Run the checks again.",
  mergeConflict: "Resolve the conflicting source before merging.",
  mergeKeepAuthoritative: "Keep the unit chosen as authoritative.",
  mergeRationale: "Add a rationale for choosing the other wording.",
  noConflict: "No conflict is recorded between these units.",
  conflictChoice: "Choose one of the two units as authoritative.",
  conflictRationale: "Add a rationale for the source you chose.",
  published: "Published",
} as const;

export const STAGE_LABELS = {
  peer: "Peer review",
  legal: "Legal approval",
  clinical: "Clinical approval",
} as const;

export const STATUS_LABELS = {
  draft: "Draft",
  in_review: "In review",
  changes_requested: "Changes requested",
  approved: "Approved",
  retired: "Retired",
} as const;

export const SERVING_LABELS = {
  live: "Live",
  stale: "Stale",
} as const;
