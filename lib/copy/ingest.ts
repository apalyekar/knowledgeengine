/** User facing copy for the ingest screen and its API. No hyphens or dashes. */
export const INGEST_COPY = {
  scanned: "This PDF looks scanned. Upload a text based version.",
  empty: "This file has no text to read.",
  cannotOpen: "This file couldn't be opened.",
  unsupported: "This file type isn't supported. Use .txt, .md, .docx or .pdf.",
  overSize: "This file is over the 5 MB limit.",
  overPages: "This file is over the 5 page limit.",
  overWords: "This file is over the 15,000 word limit.",
  duplicate: "This version is already ingested.",
  noChecks: "No units to check",
  noUnits: "No units found",
  rejectVerbatim: "A script line was not found word for word in the source.",
  rejectShort: "A script line was too short to verify against the source.",
  rejectNoLines: "A script had no lines.",
  paused: "Paused: today's limit reached.",
  upstream: "We couldn't reach the service. Try again in a moment.",
  failed: "Something went wrong. Try again.",
  injection: "Possible prompt injection found. An admin can review and continue.",
  overridden: "An admin reviewed this and chose to continue.",
  tooManyFiles: "Upload these in another batch.",
  sampleMissing: "This sample isn't available yet.",
  showcase: "Editing is turned off in the shared demo.",
  sourceRemoved: "This document was removed, so this upload stopped. Upload the file again to start a fresh document.",
  badRequest: "Choose a file and a knowledge base.",
  notFound: "We couldn't find that ingest.",
  notResumable: "This ingest can't be resumed. Upload the file again.",
  notOverridable: "Only a security stop can be overridden.",
  reasonRequired: "Add a reason for continuing.",
  resultPassed: "Ready for review",
  resultWarning: "Needs attention",
  resultStopped: "Stopped",
} as const;

export const STEP_LABELS = {
  received: "Received",
  text_extracted: "Text extracted",
  duplicate_file: "Duplicate file",
  security_screen: "Security screen",
  phi_scrub: "PHI scrub",
  diagnosis: "Diagnosis",
  sections: "Sections found",
  units_extracted: "Units extracted",
  readiness_checks: "Readiness checks",
  result: "Result",
} as const;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const grouped = (n: number) => String(n).split("").reverse().reduce((acc, d, i) => (i && i % 3 === 0 ? `${d},${acc}` : `${d}${acc}`), "");

export const ingestDetail = {
  received: (type: string, size: string) => `${type} file, ${size}`,
  extracted: (pages: number, words: number) => `${plural(pages, "page", "pages")}, ${grouped(words)} words`,
  newFile: "New file",
  screenPassed: "No injection found",
  scrubbed: (n: number) => (n === 0 ? "No personal information found" : `${plural(n, "item", "items")} masked`),
  diagnosis: (docType: string, quality: string, issues: number) =>
    `${docType || "Document"}, ${quality} quality${issues ? `, ${plural(issues, "issue", "issues")}` : ""}`,
  sections: (n: number) => plural(n, "section", "sections"),
  units: (n: number, parts: string) => `${plural(n, "unit", "units")}${parts ? `: ${parts}` : ""}`,
  noSpanish: (n: number) => `${plural(n, "unit", "units")} saved without a Spanish draft because the translation was incomplete`,
  skipped: (n: number, reason: string) => `${plural(n, "candidate", "candidates")} skipped. ${reason}`,
  checks: (fails: number, warns: number) =>
    fails ? `${fails} failing` : warns ? plural(warns, "warning", "warnings") : "All checks passed",
} as const;
