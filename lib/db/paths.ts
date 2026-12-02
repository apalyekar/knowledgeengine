/** Firestore paths. Everything product related lives under `workspaces/{wsId}`. */
export function ws(wsId: string) {
  const root = `workspaces/${wsId}`;
  const col = (name: string) => `${root}/${name}`;
  return {
    root: () => root,
    sources: () => col("sources"),
    source: (id: string) => `${col("sources")}/${id}`,
    sourceVersions: (id: string) => `${col("sources")}/${id}/versions`,
    sourceVersion: (id: string, n: number) => `${col("sources")}/${id}/versions/${n}`,
    units: () => col("units"),
    unit: (id: string) => `${col("units")}/${id}`,
    unitVersions: (id: string) => `${col("units")}/${id}/versions`,
    unitVersion: (id: string, n: number) => `${col("units")}/${id}/versions/${n}`,
    intents: () => col("intents"),
    intent: (id: string) => `${col("intents")}/${id}`,
    edges: () => col("edges"),
    edge: (id: string) => `${col("edges")}/${id}`,
    checks: () => col("checks"),
    check: (id: string) => `${col("checks")}/${id}`,
    reviews: () => col("reviews"),
    conflicts: () => col("conflicts"),
    conflict: (id: string) => `${col("conflicts")}/${id}`,
    review: (id: string) => `${col("reviews")}/${id}`,
    drift: () => col("drift"),
    driftAlert: (id: string) => `${col("drift")}/${id}`,
    audit: () => col("audit"),
    auditEvent: (id: string) => `${col("audit")}/${id}`,
    traces: () => col("traces"),
    trace: (id: string) => `${col("traces")}/${id}`,
    evalRuns: () => col("evalRuns"),
    evalRun: (id: string) => `${col("evalRuns")}/${id}`,
    apiKeys: () => col("apiKeys"),
    apiKey: (id: string) => `${col("apiKeys")}/${id}`,
    settings: () => col("settings"),
    thresholds: () => `${col("settings")}/thresholds`,
    /** Review date rules: default review period per type and what happens when a review date passes. */
    reviewSettings: () => `${col("settings")}/review`,
    /** How answers are shown on the member chat (show sources). */
    answerDisplay: () => `${col("settings")}/answerDisplay`,
    /** The advocate view's example questions, grouped (seeded workspace data). */
    advocateExamples: () => `${col("settings")}/advocateExamples`,
    riskPolicies: () => col("riskPolicy"),
    riskPolicy: (version: string | number) => `${col("riskPolicy")}/${version}`,
    handoffs: () => col("handoffs"),
    handoff: (id: string) => `${col("handoffs")}/${id}`,
    gaps: () => col("gaps"),
    gap: (id: string) => `${col("gaps")}/${id}`,
    ingestJobs: () => col("ingestJobs"),
    ingestJob: (id: string) => `${col("ingestJobs")}/${id}`,
    /** Changes whenever what answers may use changes, so every instance knows its cached snapshot is stale. */
    contentGeneration: () => `${col("meta")}/contentGeneration`,
  };
}

export const WORKSPACES = "workspaces";
export const USAGE = "usage";
/** Top level lookup from an API key id to its workspace, so a key alone finds its record (Task 17). */
export const API_KEY_INDEX = "apiKeyIndex";
export const workspacePath = (wsId: string) => `${WORKSPACES}/${wsId}`;
export const usagePath = (key: string) => `${USAGE}/${key}`;
export const apiKeyIndexPath = (keyId: string) => `${API_KEY_INDEX}/${keyId}`;
/**
 * The owner only visitor log (lib/visitors): one document per sign in, global rather than per workspace, so a
 * workspace reset or idle cleanup never removes it. Each document expires through a Firestore TTL policy on
 * `expireAt` (README.md, Google Cloud step 5).
 */
export const VISITOR_SESSIONS = "visitorSessions";
export const visitorSessionPath = (id: string) => `${VISITOR_SESSIONS}/${id}`;
