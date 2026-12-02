/**
 * User facing copy for the gaps queue, shown in the navigation as "Unanswered questions" (spec 7.17a).
 * Rule: sentence case, action first, calm and plain, never a hyphen, en dash or em dash.
 */

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Trace step details written by the answer flow when a declined question is saved to the queue. */
export const GAP_TRACE = {
  recorded: "Saved to unanswered questions so an author can draft an answer.",
  failed: "This question could not be saved to unanswered questions. The answer was not affected.",
  slow: "Saving to unanswered questions took longer than expected, so the answer went ahead. The question may still be saved.",
  skippedFailure: "Not saved to unanswered questions, because a step failed rather than the knowledge being missing.",
  skippedShowcase: "Not saved to unanswered questions, because the shared demo is read only.",
} as const;

/** Errors and notices from the draft logic and its route. */
export const GAP_COPY = {
  notFound: "We couldn't find that question. Refresh the page and try again.",
  busy: "A draft for this question is being written. Refresh in a moment to see it.",
  drafted: "Draft ready. Open it to review, edit and send it for approval.",
  existing: "This question already has a draft. Open it to continue.",
  noSource: "No approved source answers this question yet. A note was saved as a draft so the gap is tracked.",
  noteSummary: "No approved source answers this question yet.",
  noteQuestionHeading: "Question",
  noteNeededHeading: "What is needed",
  noteNeeded:
    "Add an approved source document that answers this question. Then write the answer from it, or ask a reviewer to help.",
  noteWhyHeading: "Why there is no draft answer",
  noteNoCandidates: "No published unit in this knowledge base is close to this question.",
  noteFigures: "The draft named figures that are not in the approved sources, so it was not kept.",
  noteNoRefs: "The draft did not name an approved unit with a source document, so it was not kept.",
  noteRationale: "Saved because no approved source answers this unanswered question. Nothing was invented.",
  draftRationale: (r: string) => `Drafted from an unanswered question. ${r}`.trim(),
  changeSummary: "Drafted from an unanswered question.",
  replacedReason: "Replaced by a new draft for the same question.",
} as const;

export const GAPS_SCREEN = {
  title: "Unanswered questions",
  description: "Draft answers for questions the engine declined. Each draft goes through the usual approvals.",
  filtersLabel: "Filter unanswered questions",
  kbLabel: "Knowledge base",
  anyKb: "All knowledge bases",
  apply: "Apply filter",
  clear: "Clear filter",
  results: (n: number) => plural(n, "question", "questions"),
  empty: "No unanswered questions yet. When the engine declines a general question, it appears here.",
  emptyFiltered: "No unanswered questions in this knowledge base. Clear the filter to see all of them.",
  columns: {
    question: "Question",
    kb: "Knowledge base",
    language: "Language",
    count: "Times asked",
    firstSeen: "First asked",
    lastSeen: "Last asked",
    draft: "Draft",
  },
  draft: "Draft an answer",
  drafting: "Drafting",
  openDraft: "Open the draft",
  noteDraft: "Note: no source yet",
  noDraft: "No draft yet",
  draftClosed: "The last draft was rejected or retired. Draft a new answer when you are ready.",
  lastDraft: "Last draft",
  // Detail page
  detailTitle: "Unanswered question",
  detailDescription: "See how often it was asked, the answer traces and the draft.",
  detailNotFound: "We couldn't find this question. Go back to unanswered questions and choose another.",
  backToList: "Back to unanswered questions",
  factsTitle: "About this question",
  draftTitle: "Draft",
  draftNone: "No draft yet. Draft an answer from the closest approved sources. A person reviews it before anything is published.",
  draftNote: "No approved source answered this question, so a note was saved instead of an answer.",
  draftAnswer: "A candidate answer was drafted from approved sources.",
  tracesTitle: "Answer traces",
  tracesHelp: (shown: number, total: number) =>
    shown === total
      ? `Each time this question was declined, the engine saved a trace.`
      : `Showing the latest ${shown} of ${total} traces.`,
  traceMissing: "This trace is no longer available.",
  openFullTrace: "Open the full trace",
  traceLabel: (n: number) => `Trace ${n}`,
} as const;
