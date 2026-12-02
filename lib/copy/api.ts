/**
 * User facing copy for the public Answer API (spec 7.14) and the API screen (spec 8.10).
 * No hyphens or dashes. Calm and plain: what to do first, the explanation second.
 */

/** Error messages returned by /api/v1. Each names what to do first. */
export const API_ERRORS = {
  missingKey: "Add your API key to the Authorization header as Bearer followed by the key, or sign in to try the API here.",
  badKey: "Check your API key. It is not valid, or it has been revoked.",
  badAuthorization: "Send the Authorization header as Bearer followed by your API key.",
  channelNotAllowed: (channel: string) => `Use a key for the ${channel} channel, or leave channel out of the request. This key answers for one channel only.`,
  roleNotAllowed: "Sign in as a persona that can ask questions, or use an API key.",
  tracesAdminOnly: "Use an admin key to read traces. This key can only ask questions.",
  tasksNotForMembers: "Use an advocate or external key to read guided tasks. Member keys receive member content only.",
  unknownKb: "Check the knowledge base name. Use pharmacy or member_services.",
  unitNotFound: "Check the unit id. No published unit has that id in this workspace.",
  badUnitId: "Check the unit id. Use the unit id shown in a citation or a search result.",
  traceNotFound: "Check the trace id. No trace with that id is saved in this workspace.",
  badTraceId: "Check the trace id. Use the traceId returned with an answer.",
  wrongOrigin: "Call the API with an API key. Session access works only from this site.",
  noWorkspace: "Please sign in again.",
  internal: "Something went wrong on our side. Please try again in a moment.",
  notFound: "Check the address. There is no API endpoint here.",
} as const;

/** The key manager on the API screen. */
export const API_KEYS_COPY = {
  title: "API keys",
  description: "Create a key for each system that asks questions. A key works only in this workspace and for one channel.",
  empty: "No keys yet. Create one to call the API from another system.",
  nameLabel: "Key name",
  nameHelp: "For example, the partner portal. Use up to 60 characters.",
  channelLabel: "Channel",
  channelHelp: "The channel decides what the answers contain. Member keys receive member content only.",
  channels: {
    advocate: "Advocate",
    member: "Member",
    external: "External partner",
  },
  adminLabel: "Can read traces",
  adminHelp: "Lets this key read answer traces, like a Platform Admin. Only advocate keys can have it.",
  create: "Create key",
  creating: "Creating",
  createdTitle: "Copy your new key now",
  createdText: "This is the only time the key is shown. Store it somewhere safe. If you lose it, revoke it and create another.",
  copy: "Copy key",
  copied: "Copied",
  copyFailed: "Select the key and copy it yourself.",
  secretLabel: "New API key",
  done: "Done",
  columns: {
    name: "Name",
    key: "Key",
    channel: "Channel",
    access: "Access",
    created: "Created",
    status: "Status",
    actions: "Actions",
  },
  access: { standard: "Ask questions", admin: "Ask questions and read traces" },
  active: "Active",
  revoked: "Revoked",
  revoke: "Revoke",
  revoking: "Revoking",
  confirmRevoke: (name: string) => `Revoke ${name}? Calls with this key stop working at once.`,
  confirm: "Revoke key",
  cancel: "Cancel",
  revokedNotice: (name: string) => `${name} is revoked.`,
  nameRequired: "Enter a name for the key.",
  nameTooLong: "Use 60 characters or fewer for the name.",
  tooMany: (max: number) => `Revoke a key you no longer use first. A workspace can have ${max} active keys.`,
  notFound: "This key no longer exists. Reload the page to see the current keys.",
  showcase: "You are viewing the shared demo, so creating and revoking keys is turned off.",
  tableLabel: "API keys in this workspace",
} as const;

/** The Try it form on the API screen. */
export const TRY_IT_COPY = {
  title: "Try it",
  description: "Send a real request to this workspace. Answers count toward the rate limits and today's limit like any other call.",
  endpointLabel: "Endpoint",
  authLabel: "Sign in method",
  authSession: "Use my session",
  authKey: "Use an API key",
  keyLabel: "API key",
  keyHelp: "Use an active key from this workspace. The key stays in this page and is sent only with this request.",
  channelLabel: "Channel",
  channelHelp: "With your session you can preview any channel. With a key, the key decides the channel.",
  kbLabel: "Knowledge base",
  questionLabel: "Question",
  questionPlaceholder: "For example, how much will my prescription cost?",
  unitLabel: "Unit id",
  unitPlaceholder: "For example, u_rx_tiers_en",
  traceLabel: "Trace id",
  tracePlaceholder: "For example, a traceId from an answer",
  send: "Send request",
  sending: "Sending",
  responseTitle: "Response",
  status: (status: number) => `Status ${status}`,
  retryAfter: (seconds: string) => `Try again in ${seconds} seconds.`,
  empty: "Send a request to see the response here.",
  network: "We couldn't reach the API. Check your connection and try again.",
  statusAnnouncement: (status: number) => `Response received with status ${status}.`,
  keyRequired: "Paste an API key, or choose Use my session.",
  keyNotInWorkspace: "Paste an active key from the list above. Keys from other workspaces and revoked keys are not sent from this page.",
  questionRequired: "Type a question first.",
  idRequired: "Enter an id first.",
} as const;

/** The endpoint reference on the API screen. */
export const API_DOCS_COPY = {
  title: "API",
  description: "Give other channels and AI agents the same governed answer. Every answer comes only from published, approved knowledge.",
  showcaseNote: "You are viewing the shared demo. You can read the reference and try requests with your session.",
  overviewTitle: "How it works",
  overview: [
    "Send each request with Authorization: Bearer and your key. The key sets the workspace and the channel, so a request never chooses them.",
    "Member keys receive member content only: the answer, the approved lines to show word for word and the main source. Advocate and external keys also receive unit ids, confidence scores, guided tasks and the risk tier.",
    "Questions about urgent safety or a required process get the approved script, never a generated reply. These still return status 200 with risk and handoff set. Search returns no units for them, only risk and handoff.",
    "When no approved answer exists, the response is status 200 with abstained set to true and a message for the channel.",
    "The API is for server to server calls. Browsers on other sites cannot call it.",
  ],
  baseUrlLabel: "Base address",
  referenceTitle: "Endpoint reference",
  referenceDescription: "Generated from the same schemas the API uses to check each request.",
  auth: "Authentication",
  authAny: "Any key, or your session from this site.",
  authAdmin: "An admin key, or a Platform Admin session.",
  request: "Request body",
  noBody: "No request body.",
  response: "Response",
  responseFor: (who: string) => `Response for ${who}`,
  sample: "Example",
  errorsTitle: "Errors",
  errorsDescription: "Every error has an error message to show and a code to check in code.",
  errorColumns: { status: "Status", code: "Code", meaning: "When it happens" },
  errors: [
    { status: 400, code: "invalid_request", meaning: "The body is not valid. The message names the field, or asks for a question." },
    { status: 401, code: "unauthorized", meaning: "The key is missing, not valid or revoked." },
    { status: 403, code: "forbidden", meaning: "The key's channel or access does not allow this request." },
    { status: 404, code: "not_found", meaning: "The knowledge base, unit or trace does not exist in the key's workspace." },
    { status: 413, code: "payload_too_large", meaning: "The body is larger than 128 KB." },
    { status: 429, code: "rate_limited", meaning: "Too many calls. Wait for the seconds in the Retry After header." },
    { status: 429, code: "daily_limit", meaning: "The demo reached today's limit. Retry After gives the seconds until it resets." },
    { status: 503, code: "upstream_unavailable", meaning: "An AI service did not respond. Retry after the seconds in Retry After. No answer text is sent." },
  ],
  limitsTitle: "Limits",
  limits: [
    "10 calls a minute for each key.",
    "60 calls a minute from each address, across the whole app.",
    "30 answers a minute for each workspace.",
    "Questions up to 4 KB, request bodies up to 128 KB, and the last 4 turns of history.",
    "600 AI calls a day for each workspace and 6,000 across the demo.",
  ],
  audiences: {
    full: "advocate and external keys",
    member: "member keys",
  },
} as const;

/** Short endpoint descriptions for the reference. */
export const API_ENDPOINT_COPY = {
  answer: {
    title: "Answer a question",
    description:
      "Chooses the right knowledge base, then answers from published units with citations. Citations are always returned, whatever the workspace shows in its own member chat, so you decide what to show.",
  },
  kbAnswer: {
    title: "Answer within one knowledge base",
    description: "Answers from one knowledge base only: pharmacy or member_services.",
  },
  kbSearch: {
    title: "Search one knowledge base",
    description:
      "Returns ranked published units without writing an answer. Questions about urgent safety or a required process return no units, only risk and handoff, so you can route them. Member keys never receive guided tasks.",
  },
  unit: {
    title: "Read a published unit",
    description: "Returns the published version of a unit. Drafts and newer working copies are never returned.",
  },
  trace: {
    title: "Read an answer trace",
    description: "Returns every step of an answer: checks, scores, units and decisions. Admin keys only.",
  },
} as const;
