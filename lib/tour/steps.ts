/** The guided tour steps from spec 7.2. No imports, so the tour panel can use it in the browser. */
export type TourStep = {
  step: number;
  /** Personas offered as "Switch to {name}" shortcuts, in the order the step uses them. */
  personaIds: readonly string[];
  optional?: true;
};

export const TOUR_STEPS: readonly TourStep[] = [
  { step: 1, personaIds: ["priya"] },
  { step: 2, personaIds: ["marcus"] },
  { step: 3, personaIds: ["dana"] },
  { step: 4, personaIds: ["lena"] },
  { step: 5, personaIds: ["sam", "alex"] },
  { step: 6, personaIds: ["priya"] },
  { step: 7, personaIds: ["priya"], optional: true },
];

/** Which steps are done, in step order. */
export type TourProgress = { step: number; done: boolean }[];
