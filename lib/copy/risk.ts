import { GOVERNANCE_COPY } from "./governance";

/** User facing copy for risk tiering and the governed risk policy. No hyphens or dashes. */
export const RISK_COPY = {
  notAllowed: GOVERNANCE_COPY.notAllowed,
  badRequest: GOVERNANCE_COPY.badRequest,
  notFound: "We couldn't find that risk policy version.",
  invalid: "Check the proposed policy. Some fields are missing or not valid.",
  noChange: "Change at least one part of the policy.",
  needsSafety: "Keep urgent safety phrases in both English and Spanish.",
  needsUnclassified: "Keep a person handoff for questions that cannot be classified.",
  unmapped: "Give every category used in a rule a script and a team to route to.",
  missingTier: "Keep a definition for every tier from R0 to R4.",
  emptyPhrase: "Give every phrase at least one letter or number.",
  pending: "A proposed change is already waiting for Legal. Approve or reject it first.",
  stale: "The active risk policy changed after this proposal was started. Start again from the current version.",
  changed: "The risk policy changed while you were working. Reload and try again.",
  notWaiting: "This version is not waiting for a decision.",
  ownProposal: "Someone other than the person who proposed this change must approve it.",
  commentRequired: "Add a comment to explain this decision.",
} as const;

/** Display names for risk categories in the policy screen, advocate banners and handoff log. */
export const RISK_CATEGORY_LABELS: Record<string, string> = {
  safety: "Urgent safety",
  member_specific: "Member specific",
  grievance: "Grievance",
  appeal: "Coverage decision or appeal",
  clinical_advice: "Clinical advice",
  enrollment: "Enrollment or plan change",
  fraud: "Fraud, waste or abuse",
  legal_threat: "Legal or regulatory threat",
  supervisor: "Supervisor request",
  contact_request: "Member Services contact request",
  bereavement: "Bereavement",
  privacy: "Privacy request",
  unclassified: "Needs a person to review",
};

export const RISK_POLICY_STATUS_LABELS = {
  draft: "Draft",
  in_review: "Waiting for Legal",
  approved: "Active",
  retired: "Retired",
} as const;
