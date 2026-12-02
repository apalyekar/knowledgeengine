/**
 * User facing copy for the guided tour panel (spec 7.2). Sentence case, action first, never a hyphen,
 * en dash or em dash.
 */
export const TOUR_COPY = {
  title: "Guided tour",
  intro: "Follow one document from upload to a cited answer. Each step ticks itself when it is done.",
  progress: (done: number, total: number) => `${done} of ${total} steps done`,
  hide: "Hide tour",
  done: "Done",
  notDone: "Not done yet",
  optional: "Optional",
  switchTo: (name: string) => `Switch to ${name}`,
  switching: "Switching",
  switchFailed: "Switching did not work. Try again, or use Switch user in the account menu.",
  current: (name: string) => `Signed in as ${name}`,
  loadError: "The tour progress could not be loaded. It will try again when you move to another screen.",
  showcase: "You are viewing the shared demo, so the steps that change content are turned off. You can still ask questions.",
  steps: {
    1: {
      who: "As Priya",
      text: "Upload the Rx pricing document. Check the masked personal details, the readiness checks and the extracted pieces, then submit them for review.",
    },
    2: { who: "As Marcus", text: "Approve the article and the copay rules as the peer reviewer." },
    3: { who: "As Dana", text: "Merge the duplicate pricing disclaimer, then approve the disclaimer with the attestation." },
    4: { who: "As Lena", text: "Approve the clinical note about generic substitution." },
    5: {
      who: "As Sam, then Alex",
      text: "Ask “How much will my prescription cost?” and open Why this answer. This ticks when both channels give a cited answer.",
    },
    6: {
      who: "As Priya",
      text: "In Document changes, choose Apply document change for the Rx pricing update, then follow the alert to the proposed updates.",
    },
    7: { who: "As Priya", text: "Upload the vendor FAQ to see the security screen stop a hidden instruction." },
  } as Record<number, { who: string; text: string }>,
} as const;
