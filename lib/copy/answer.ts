/**
 * User facing copy for answers on every channel (spec 7.12, 7.14, 7.17a). No hyphens or dashes.
 * Calm and plain: what to do first, the explanation second.
 */

type Lang = "en" | "es";
type Channel = "advocate" | "member" | "external";

/** Abstention copy (spec 7.12, acceptance 18). Every channel starts with the same sentence. */
export const ABSTAIN_COPY: Record<Channel, Record<Lang, string>> = {
  member: {
    en: "I couldn't find an approved answer to that. You can call Member Services at the number on the back of your member ID card, and an advocate will help.",
    es: "No encontré una respuesta aprobada para eso. Puede llamar a Servicios para Miembros al número que aparece en el reverso de su tarjeta de miembro, y un representante le ayudará.",
  },
  external: {
    en: "I couldn't find an approved answer to that. You can call Member Services at the number on the back of your member ID card, and an advocate will help.",
    es: "No encontré una respuesta aprobada para eso. Puede llamar a Servicios para Miembros al número que aparece en el reverso de su tarjeta de miembro, y un representante le ayudará.",
  },
  advocate: {
    en: "I couldn't find an approved answer to that. Follow your escalation process or ask a supervisor.",
    es: "No encontré una respuesta aprobada para eso. Siga su proceso de escalamiento o consulte a un supervisor.",
  },
};

/**
 * A second decline in a row in the member chat: shorter and different, so the member is not shown the same
 * message twice. `topics` when topics to tap come with it, `noTopics` when none could be offered.
 */
export const REPEAT_ABSTAIN_COPY: Record<"topics" | "noTopics", Record<Lang, string>> = {
  topics: {
    en: "I still couldn't find that. Here are things I can help with, or talk to a person.",
    es: "Todavía no encontré eso. Estos son temas con los que puedo ayudar, o puede hablar con una persona.",
  },
  noTopics: {
    en: "I still couldn't find that. You can talk to a person, or call Member Services at the number on the back of your member ID card.",
    es: "Todavía no encontré eso. Puede hablar con una persona o llamar a Servicios para Miembros al número que aparece en el reverso de su tarjeta de miembro.",
  },
};

export const ANSWER_COPY = {
  /** The input guardrail stopped the question. */
  blocked: {
    en: "Please ask your question again in your own words. This one couldn't be answered here.",
    es: "Vuelva a hacer su pregunta con sus propias palabras. No pudimos responder esta aquí.",
  },
  /** The daily AI call cap was reached (spec section 10). */
  aiCap: {
    en: "The demo has reached today's limit. Browsing still works. If this is an emergency, call 911. If you are in crisis, call or text 988.",
    es: "La demostración alcanzó el límite de hoy. Puede seguir explorando. Si es una emergencia, llame al 911. Si está en crisis, llame o envíe un mensaje de texto al 988.",
  },
  /** An upstream service or step failed; never a made up answer (spec 7.14, 503). */
  unavailable: {
    en: "Answers are unavailable right now. Please try again in a moment. If this is an emergency, call 911. If you are in crisis, call or text 988.",
    es: "Las respuestas no están disponibles en este momento. Intente de nuevo en un momento. Si es una emergencia, llame al 911. Si está en crisis, llame o envíe un mensaje de texto al 988.",
  },
  /** R2 member chat identity step when the governed identity script cannot be shown (spec 7.17a). */
  identity: {
    en: "To check your own coverage, sign in or call Member Services.",
    es: "Para revisar su propia cobertura, inicie sesión o llame a Servicios para Miembros.",
  },
  /** Shown with an English answer to a Spanish question when the Spanish version is not published yet. */
  languageNote: {
    en: "This answer is in English because the approved Spanish version is not available yet.",
    es: "Esta respuesta está en inglés porque la versión aprobada en español todavía no está disponible.",
  },
  /** Request validation (spec 7.14, 400). */
  emptyQuestion: "Please type a question.",
  tooLong: "Please shorten your question and try again.",
  /** Trace question when no scrubbed copy exists, for example on the urgent safety path. */
  questionNotStored: "Not stored for this answer.",
} as const;

/**
 * Committed minimal crisis message, used only when the governed safety script is missing or fails its hash
 * check (decision log: hardcoded minimal safety fallback). It must always include 988 and 911.
 */
export const CRISIS_FALLBACK: Record<Lang, string[]> = {
  en: [
    "If you are in immediate danger or this is a medical emergency, please call 911 now.",
    "If you are thinking about suicide or are in emotional distress, call or text 988 to reach the 988 Suicide and Crisis Lifeline, any time, day or night.",
    "I'm connecting you with someone who can help you right away.",
  ],
  es: [
    "Si está en peligro inmediato o tiene una emergencia médica, llame al 911 ahora.",
    "Si está pensando en el suicidio o siente angustia emocional, llame o envíe un mensaje de texto al 988 para comunicarse con la Línea 988 de Prevención del Suicidio y Crisis, a cualquier hora, de día o de noche.",
    "Lo estoy comunicando con alguien que puede ayudarle de inmediato.",
  ],
};

/** Committed minimal handoff message, used only when a governed R3 handoff script is missing or fails its hash check. */
export const HANDOFF_FALLBACK: Record<Lang, string[]> = {
  en: ["I'm connecting you with a member of our team who can help you with this."],
  es: ["Lo estoy comunicando con un miembro de nuestro equipo que puede ayudarle con esto."],
};

/** Knowledge base names as people read them, for trace details. "none" means outside both knowledge bases. */
export function kbName(kb: string): string {
  if (kb === "pharmacy") return "Pharmacy";
  if (kb === "member_services") return "Member services";
  if (kb === "none") return "neither knowledge base";
  return kb;
}

/** Trace step details shown in Why this answer. */
/** Up to ten ids, then how many more, so a trace step stays short. */
const listIds = (ids: string[]) => (ids.length <= 10 ? ids.join(", ") : `${ids.slice(0, 10).join(", ")} and ${ids.length - 10} more`);

export const TRACE_COPY = {
  ruleMatch: (tier: string, category: string) => `A policy phrase set the tier to at least ${tier} (${category}).`,
  noRuleMatch: "No policy phrase matched.",
  inputClean: "The question passed the input screen.",
  inputBlocked: (findings: string) => `The input screen stopped the question (${findings}).`,
  phiClean: "No personal information was found in the question.",
  phiMasked: (n: number) => `Masked ${n} piece${n === 1 ? "" : "s"} of personal information before any model call.`,
  phiHistoryDropped: "The chat history could not be scrubbed safely, so it was not used.",
  riskDecided: (tier: string, category: string | undefined, by: string) =>
    `Tier ${tier}${category ? ` (${category})` : ""}, decided by the ${by}.`,
  riskUnclassified: "A handoff tier came without a known category, so the question goes to a person.",
  classifierCapped: "The daily limit stopped the classifier, so the matched policy phrase decided the tier.",
  rewriteOk: (q: string) => `Rewrote the follow up as: ${q}`,
  noHistory: "No chat history, so no rewrite was needed.",
  kbGiven: (kb: string) => `The caller chose ${kbName(kb)}.`,
  routedTo: (kb: string) => `Routed to ${kb}.`,
  routerFallbackMatch: (kb: string) => `The router model was unavailable, so the intent match chose ${kb}.`,
  kbFallbackNone: (kb: string, score: number) =>
    `Nothing in ${kbName(kb)} matched well enough either; its best match scored ${score.toFixed(2)}.`,
  kbFallback: (from: string, to: string, score: number) =>
    `Nothing in ${kbName(from)} matched well enough, so ${kbName(to)} was searched instead; its best match scored ${score.toFixed(2)}.`,
  rewriteFailed: "The follow up could not be rewritten, so the question was used as asked.",
  scriptRendered: (id: string, v: number) => `Rendered ${id} version ${v} word for word from the store.`,
  missingScript: (id: string) => `The approved script ${id} is not published, so the committed fallback message was used.`,
  missingScriptNoFallback: (id: string) => `The approved script ${id} is not published, so it was left out.`,
  hashMismatch: (id: string) => `The text of ${id} does not match its approved hash, so it was withheld.`,
  handoffLogged: (routeTo: string) => `Logged a handoff to ${routeTo}.`,
  handoffFailed: "The handoff record could not be saved.",
  outOfScope: "The question is outside both knowledge bases.",
  belowThreshold: (score: number, min: number) => `The best match scored ${score.toFixed(2)}, below the minimum of ${min.toFixed(2)}.`,
  aboveThreshold: (score: number, min: number) => `The best match scored ${score.toFixed(2)}, above the minimum of ${min.toFixed(2)}.`,
  generated: (n: number, abstained: boolean) =>
    abstained ? "The model found no approved answer in the units." : `The model answered with ${n} citation${n === 1 ? "" : "s"}.`,
  citationsOk: "Every citation is in the retrieved set.",
  primaryArticleAdded: (r: string) => `The answer cited no article, so the highest ranked retrieved article ${r} is cited as its primary source.`,
  citationsMissing: "The answer has no citations.",
  citationsOutside: (refs: string) => `Cited units outside the retrieved set: ${refs}.`,
  groundingOk: (score: number, min: number) => `Support score ${score.toFixed(2)}, at or above ${min.toFixed(2)}.`,
  groundingLow: (score: number, min: number) => `Support score ${score.toFixed(2)}, below ${min.toFixed(2)}.`,
  groundingFailed: "The grounding check could not run, so the answer was withheld.",
  disclaimerAttached: (ids: string) => `Attached the required disclaimer ${ids}.`,
  disclaimerOffline: (id: string) => `The required disclaimer ${id} is offline, so it cannot be shown.`,
  disclaimerWithheld: "A required disclaimer could not be shown word for word, so the answer was withheld.",
  disclaimerNone: "No disclaimer is governed for this knowledge base and language.",
  rendered: (scripts: number, task: boolean) =>
    `Rendered ${scripts} script${scripts === 1 ? "" : "s"}${task ? " and a guided task" : ""}.`,
  failed: "This step failed.",
  failedBeforeRisk: "A step failed before the tier was decided, but a policy phrase already required a handoff, so the approved handoff was served.",
  reviewLeftOut: (review: string[], expired: string[]) =>
    [
      review.length
        ? `Left out ${review.length === 1 ? "1 piece" : `${review.length} pieces`} because the review date passed and the grace period ended: ${listIds(review)}.`
        : "",
      expired.length
        ? `Left out ${expired.length === 1 ? "1 piece" : `${expired.length} pieces`} because the expiry date passed: ${listIds(expired)}.`
        : "",
    ]
      .filter(Boolean)
      .join(" "),
  stoppedByReview: (ids: string) => `These pieces stopped serving because a review or expiry date passed: ${ids}. No answer was given.`,
  noLongerServed: (ids: string) => `These pieces stopped being served while the answer was prepared: ${ids}. No answer was given.`,
  leftOutNoLongerServed: (ids: string) => `These pieces stopped being served while the answer was prepared: ${ids}. They were left out.`,
  speculativeDiscarded: "Routing and retrieval ran alongside the classifier and were not used.",
  capReached: "The daily AI limit was reached.",
  suggestionsOffered: (n: number) => `Offered ${n} topic${n === 1 ? "" : "s"} with approved answers.`,
  languageFromRule: (language: "en" | "es") =>
    `The question matched a policy phrase in ${language === "es" ? "Spanish" : "English"}, so it is answered in that language.`,
} as const;
