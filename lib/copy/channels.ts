/**
 * User facing copy for the advocate workspace, the member chat and Why this answer (spec 7.12, 8.7 to 8.9).
 * No hyphens or dashes. Calm and plain: what to do first, the explanation second.
 */

type Lang = "en" | "es";

/** Shared by both channels and the answer route. */
export const CHANNEL_COPY = {
  /** Spec section 10: rate limit hit. */
  rateLimited: "You're asking quickly. Try again in a few seconds.",
  /** The browser could not reach the server, or the answer took too long. */
  network: "We couldn't reach Knowledge Engine. Check your connection and try again.",
  timeout: "This is taking longer than usual. Please try again.",
} as const;

export const ADVOCATE_COPY = {
  /** Shown at the top while this workspace has enough recent answers (median of the last 20). */
  responseTime: (seconds: number) => `Answers are taking about ${seconds} ${seconds === 1 ? "second" : "seconds"} right now.`,
  title: "Advocate workspace",
  description: "Ask a question while you help a member and get one cited answer from published knowledge.",
  questionLabel: "Question",
  questionHelp: "Ask in English or Spanish. Answers come only from published, approved knowledge.",
  questionPlaceholder: "For example, how much will my prescription cost?",
  ask: "Ask",
  asking: "Asking",
  pendingTitle: "Finding an approved answer",
  pendingText: "This usually takes 10 to 40 seconds. You can type your next question while you wait.",
  emptyState: "Type a question above to get a cited answer, the script to read and any guided task.",
  answerTitle: "Answer",
  sources: "Sources",
  sourceOfRecord: "Source of record",
  noSourceOfRecord: "No source of record",
  version: (v: number) => `v${v}`,
  versionLong: (v: number) => `version ${v}`,
  confidence: "Confidence",
  confidenceLabels: { high: "high", medium: "medium", low: "low" },
  stale: "Update pending review",
  staleTooltip: "A newer version of a cited unit is waiting for review. This answer uses the last published version.",
  whyThisAnswer: "Why this answer",
  abstainedTitle: "No approved answer",
  fallbackTitle: "Read this to the member",
  fallbackNote: "The approved script could not be shown, so this is the committed minimal message.",
  askedLabel: "You asked",
  errorTitle: "No answer this time",
  suggestionsTitle: "Topics with approved answers",
  tryAsking: "Try asking",
  /** Small headings over the advocate example questions. */
  exampleGroups: {
    answers: "Answers",
    identity: "Identity check first",
    handoffs: "Handoffs",
    not_covered: "Not covered",
  },
  suggestionsHelp: "Select a topic to ask its question.",
} as const;

export const SCRIPT_PANEL = {
  title: "Read exactly as written",
  verbatimLegal: "Verbatim (Legal)",
  verbatimClinical: "Verbatim (Clinical)",
  usage: { opening: "Opening", closing: "Closing", disclaimer: "Disclaimer" },
} as const;

export const TASK_PANEL = {
  title: "Guided task",
  gather: "Have these ready",
  step: (n: number) => `Step ${n}`,
  kinds: {
    instruction: "Do",
    input: "Ask",
    lookup: "Look up",
    decision: "Decide",
    subtask: "Follow",
    escalate: "Escalate",
  },
  system: (s: string) => `In ${s}`,
  chooseBranch: "Choose what applies",
  next: "Next step",
  done: "Task complete",
  doneText: "You reached the end of this task.",
  escalateNote: "Escalation step. Hand the member to the team named here.",
  startOver: "Start over",
  current: "Current step",
  chose: (condition: string) => `Chose: ${condition}`,
} as const;

export const RISK_BANNER = {
  urgentTitle: "Urgent: warm transfer now",
  urgentText: "The member may be at risk. Read the script, then transfer to the crisis line.",
  warmTransfer: "Warm transfer now",
  transferNoted: "Transfer noted in this demo. Stay with the member until the crisis line answers.",
  requiredTitle: (category: string) => `Required process: ${category}`,
  requiredText: "Read the script, then complete the guided task.",
  requiredTextNoTask: "Read the script, then route the member as it says.",
  routeTo: (team: string) => `Route to: ${team}`,
  expedited: "Member says waiting could seriously harm their health",
  expeditedHelp: "Mark the appeal as expedited in the intake.",
} as const;

export const MEMBER_COPY = {
  /** Shown at the top while this workspace has enough recent answers (median of the last 20). */
  responseTime: (seconds: number) => `Replies usually take about ${seconds} ${seconds === 1 ? "second" : "seconds"}.`,
  title: "Chat with us",
  description: "Ask a question about your plan. Answers come from approved plan information.",
  inputLabel: "Your question",
  inputHelp: "You can ask in English or Spanish.",
  placeholder: "Type your question",
  send: "Send",
  sending: "Sending",
  pending: "Looking for an approved answer. This can take up to a minute.",
  welcome: "Hi, I can help with questions about your prescriptions and your plan. What would you like to know?",
  you: "You",
  assistant: "Plan assistant",
  source: (title: string, version: number) => `Source: ${title}, version ${version}`,
  transcriptLabel: "Conversation",
  pinnedLabel: "Help is available now",
  showMessage: "Show full message",
  hideMessage: "Hide full message",
  newChat: "Start a new chat",
  privacyNote: "Please don't share your member ID or other personal details in this chat.",
  /** Always available: sends the contact request, answered with the approved Member Services message. */
  talkToPerson: "Talk to a person",
  tryAsking: "Try asking",
  exampleQuestions: "Example questions",
} as const;

/** What the Talk to a person button sends, in the language of the conversation. The policy phrases match it. */
export const CONTACT_REQUEST: Record<Lang, string> = {
  en: "Talk to a person",
  es: "Quiero hablar con una persona",
};

/** The heading over topics to tap after a decline, in the language of the answer. */
export const SUGGESTIONS_LABEL: Record<Lang, string> = {
  en: "Things I can help with",
  es: "Temas con los que puedo ayudar",
};

/**
 * Spec section 10: after an urgent safety turn, every following answer in the session starts with this line.
 * It repeats the resources in the approved safety script (988 and 911).
 */
export const RESOURCES_PREFIX: Record<Lang, string> = {
  en: "If you need help right away, call or text 988, or call 911 in an emergency.",
  es: "Si necesita ayuda de inmediato, llame o envíe un mensaje de texto al 988, o llame al 911 en una emergencia.",
};

export const TRACE_VIEW = {
  title: "Why this answer",
  description: "Each step the engine took for this answer, in order, with its result.",
  summaryDescription: "A summary of the steps the engine took for this answer, in order, with their results.",
  fullTitle: "Answer trace",
  sample: "Sample",
  sampleNote: "A sample trace that came with the starting content. It is not an answer given in this workspace and is left out of answer counts, rates and response times.",
  notFound: "We couldn't find that answer trace in this workspace.",
  backToAdvocate: "Back to the advocate workspace",
  openFull: "Open the full trace",
  outcome: "Outcome",
  outcomes: { answered: "Answered", abstained: "No approved answer" },
  reason: "Reason",
  reasons: {
    no_match: "No published unit matched well enough",
    insufficient_support: "The answer was not supported well enough by its sources",
    out_of_scope: "Outside both knowledge bases",
    medical_advice: "Clinical advice goes to a pharmacist or nurse",
    blocked: "Stopped by the input screen",
    ai_cap: "Daily AI limit reached",
    error: "A step failed, so nothing was made up",
  } as Record<string, string>,
  risk: "Risk",
  riskLabel: (tier: string, category: string | undefined) => (category ? `${tier}, ${category}` : tier),
  decidingStep: "Deciding step",
  totalTime: "Total time",
  model: "Model",
  noModel: "No model call",
  versions: "Prompt and policy versions",
  noVersions: "None recorded",
  question: "Question (scrubbed)",
  channel: "Channel",
  tokens: "Tokens in and out",
  cost: "Estimated cost",
  units: "Units used",
  createdAt: "Asked at",
  steps: "Steps",
  ms: (ms: number) => `${String(Math.round(ms)).replace(/\B(?=(\d{3})+(?!\d))/g, ",")} ms`,
  decidingBadge: "Decided here",
  scores: "Scores",
  unitIds: "Units",
  status: { ok: "Passed", blocked: "Blocked", abstain: "Abstained", error: "Error" },
  /** Step details in the Advocate's summary: category names, never tier codes or unit ids. */
  summaryDetails: {
    ruleMatched: "A policy phrase matched, so the question needs a required process or urgent care.",
    classified: "The risk classifier rated the question.",
    classifierFailed: "The risk classifier could not run, so the question went to a person.",
    riskDecided: (category: string) => `Handled as: ${category}.`,
    riskGeneral: "No required process applies, so the answer comes from published knowledge.",
    rendered: "Showed the approved wording word for word.",
    scriptWithheld: "An approved script did not match its approved wording, so it was withheld.",
    missingScript: "An approved script was not available, so the committed message was shown.",
    disclaimerAttached: "Attached the required disclaimer word for word.",
    citationsWithheld: "A citation was not among the retrieved units, so the answer was withheld.",
  },
  stepLabels: {
    "risk.rules": "Policy phrases",
    "guardrail.input": "Input screen",
    "guardrail.history": "History screen",
    "guardrail.phi": "Personal information scrub",
    rewrite: "Follow up rewrite",
    "risk.classify": "Risk classifier",
    risk: "Risk decision",
    speculative: "Early routing",
    router: "Router",
    "router.fallback": "Other knowledge base",
    retrieve: "Retrieval",
    "retrieve.bm25": "Keyword search",
    "retrieve.vector": "Meaning search",
    fuse: "Fusion",
    rerank: "Rerank",
    graph: "Linked units",
    language: "Language",
    threshold: "Match threshold",
    generate: "Answer generation",
    "guardrail.citations": "Citation check",
    "citations.primary": "Primary source",
    "guardrail.grounding": "Grounding check",
    "guardrail.disclaimer": "Required disclaimer",
    "guardrail.output": "Output screen",
    render: "Verbatim rendering",
    handoff: "Handoff record",
    gap: "Unanswered questions",
    suggestions: "Topic suggestions",
    missing_script: "Missing script",
    verbatim_hash_mismatch: "Verbatim hash check",
    answer: "Answer",
  } as Record<string, string>,
  versionLabels: {
    riskPolicy: "Risk policy",
    core: "Core rules",
    risk: "Risk context",
    channel: "Channel profile",
    answer: "Answer prompt",
    rewrite: "Rewrite prompt",
  } as Record<string, string>,
} as const;
