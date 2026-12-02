/** User facing copy for the readiness checks. No hyphens or dashes. */
export const CHECK_LABELS = {
  phi: "PHI scan",
  duplicates: "Duplicates",
  classification: "Classification",
  completeness: "Completeness",
  sourceOfRecord: "Source of record",
  parity: "English and Spanish parity",
  reviewDate: "Review and expiry dates",
} as const;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export const CHECK_COPY = {
  phi: {
    pass: "No personal information found in this unit.",
    fail: (n: number) => `Personal information found (${plural(n, "item", "items")}). Remove it before review.`,
  },
  duplicates: {
    pass: "No similar unit found.",
    noEmbedding: "Not compared yet because this unit has no embedding.",
    duplicate: (title: string, pct: number) => `Duplicate of "${title}" (${pct}% similar). Merge or remove one.`,
    nearWording: (title: string, pct: number) =>
      `Close to "${title}" (${pct}% similar). Same meaning, different wording. Review a merge.`,
    nearConflict: (title: string, pct: number) =>
      `Close to "${title}" (${pct}% similar), but the facts differ. Legal or Clinical must choose the source.`,
  },
  classification: {
    pass: (pct: number) => `Type and intent assigned at ${pct}% confidence.`,
    noIntent: "Assign at least one intent.",
    lowConfidence: (pct: number, min: number) => `Classification confidence is ${pct}%. It needs ${min}% or more.`,
  },
  completeness: {
    pass: "All required fields are present.",
    noSections: "Add at least one section.",
    noTrigger: "Add a trigger.",
    noSteps: "Add at least one step.",
    noBranches: (id: string) => `Decision step ${id} needs at least one branch.`,
    badNext: (id: string, next: string) => `Step ${id} points to ${next}, which does not exist.`,
    noLines: "Add at least one verbatim line.",
    emptyLine: (id: string) => `Line ${id} is empty.`,
    noUsage: "Choose where this script is used.",
  },
  sourceOfRecord: {
    pass: "Linked to a source with a source of record.",
    none: "Link at least one source section.",
    missing: "None of the linked sources has a source of record.",
  },
  parity: {
    passEn: "A Spanish variant is current.",
    passEs: "Matches its English original.",
    noEs: "No Spanish variant yet. English can publish first.",
    staleEs: (es: number, en: number) => `The Spanish variant tracks version ${es}. English is at version ${en}.`,
    lines: (en: number, es: number) => `English has ${plural(en, "line", "lines")} and Spanish has ${es}. They must match.`,
    noOriginal: "This Spanish unit has no English original.",
  },
  reviewDate: {
    pass: "Review date is set and in the future.",
    missing: "Set a review date.",
    past: "The review date has passed. Choose a future date.",
    expiry: "The expiry date must be after the review date.",
  },
} as const;
