import type { Role } from "./personas";

/** One entry per row of the permission matrix in spec section 6.1. */
export const ACTIONS = [
  "ingest",
  "editDraft",
  "submit",
  "acceptSuggestion",
  "approvePeer",
  "approveLegal",
  "approveClinical",
  "publish",
  "retireSource",
  "resolveConflict",
  "simulateDrift",
  "askAdvocate",
  "askMember",
  "viewPlatform",
  "runEvals",
  "manageKeys",
  "resetWorkspace",
  "viewLibrary",
  "proposeRiskPolicy",
  "approveRiskPolicy",
  "viewGaps",
  "draftGap",
  "viewHandoffs",
  "editThresholds",
  "editSettings",
] as const;
export type Action = (typeof ACTIONS)[number];

/** The matrix for demo roles. The owner role is not listed: it holds every action (see can). */
const PERMISSIONS: Record<Action, readonly Role[]> = {
  // Ingest sample source, run checks
  ingest: ["author", "admin"],
  // Edit draft, resolve check, submit for review
  editDraft: ["author"],
  submit: ["author"],
  // Accept or reject merge, split and tag suggestions
  acceptSuggestion: ["author", "reviewer"],
  // Peer approve article or task (not own work, enforced in governance)
  approvePeer: ["reviewer"],
  // Approve legal or verbatim unit
  approveLegal: ["legal"],
  // Approve clinical unit
  approveClinical: ["clinical"],
  // Publish after required approvals
  publish: ["reviewer", "legal", "clinical"],
  // Retire a source of record
  retireSource: ["legal", "admin"],
  // Resolve conflict of authority between sources
  resolveConflict: ["legal", "clinical"],
  // Simulate source change (drift demo)
  simulateDrift: ["author", "admin"],
  // Advocate search and answer
  askAdvocate: ["advocate", "admin"],
  // Member chat
  askMember: ["member", "admin"],
  // View traces, evals, audit; run evals; manage keys; reset workspace
  viewPlatform: ["admin"],
  runEvals: ["admin"],
  manageKeys: ["admin"],
  resetWorkspace: ["admin"],
  // View library (published units)
  viewLibrary: ["author", "reviewer", "legal", "clinical", "advocate", "admin"],
  // Propose and approve a risk policy change
  proposeRiskPolicy: ["admin"],
  approveRiskPolicy: ["legal"],
  // Gaps queue: view and draft an answer
  viewGaps: ["author", "reviewer", "admin"],
  draftGap: ["author", "reviewer", "admin"],
  // View handoff log
  viewHandoffs: ["legal", "clinical", "admin"],
  // Thresholds editor (spec 7.18, Admin)
  editThresholds: ["admin"],
  // Workspace settings: review dates and answer display (Admin)
  editSettings: ["admin"],
};

/**
 * Whether a role may take an action. The owner role holds the union of every role's permissions (owner decision
 * 2026-12-01); separation of duties (two person review, one stage per person, nobody decides their own risk
 * policy) is enforced by the governance rules on the person, not the role, so it still applies to the owner.
 */
export function can(role: Role, action: Action): boolean {
  if (!Object.hasOwn(PERMISSIONS, action)) return false;
  if (role === "owner") return true;
  return PERMISSIONS[action].includes(role);
}

/**
 * The demo role whose permission an action uses, for audit entries of the owner: the first role in the matrix row
 * that is not the owner. Null for an unknown action.
 */
export function roleForAction(action: Action): Role | null {
  if (!Object.hasOwn(PERMISSIONS, action)) return null;
  return PERMISSIONS[action][0] ?? null;
}

export function canAny(role: Role, actions: readonly Action[]): boolean {
  return actions.some((action) => can(role, action));
}
