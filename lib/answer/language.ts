/**
 * Detects whether a question is Spanish or English for `language: "auto"` (spec 7.10: answer in the language
 * asked). A deterministic check of Spanish punctuation and common words, so no model call is spent. Anything
 * unclear is English.
 */
const SPANISH_WORDS = new Set([
  "el", "la", "los", "las", "un", "una", "de", "del", "que", "qué", "por", "para", "con", "sin", "mi", "mis", "su",
  "sus", "es", "está", "están", "estoy", "son", "como", "cómo", "cuánto", "cuánta", "cuándo", "dónde", "cuál",
  "porque", "pero", "también", "yo", "me", "se", "lo", "le", "muy", "más", "puedo", "puede", "quiero", "tengo",
  "necesito", "receta", "recetas", "medicamento", "medicamentos", "farmacia", "costo", "cuesta", "costará",
  "negaron", "ayuda", "hola", "gracias", "plan", "seguro", "nivel", "niveles", "resurtido", "resurto", "pastillas",
  "vivir", "morir", "queja", "esposo", "esposa", "falleció", "sí", "no", "y", "o", "en", "al",
  // "a" is also an English word; counted on both sides it no longer tips Spanish crisis phrases to English.
  "a", "veo", "sentido", "seguir", "nada", "ya", "hacer", "hago",
]);
const ENGLISH_WORDS = new Set([
  "the", "a", "an", "of", "to", "for", "with", "my", "is", "are", "am", "how", "what", "why", "when", "where",
  "which", "can", "could", "will", "would", "do", "does", "did", "i", "you", "it", "this", "that", "and", "or",
  "in", "on", "at", "much", "cost", "drug", "prescription", "refill", "pharmacy", "plan", "copay", "tier", "should",
  "be", "was", "not", "no",
]);

export function detectLanguage(text: string): "en" | "es" {
  return detectLanguageDetail(text).language;
}

/**
 * The detected language and whether the call was close: a tie or a one word margin, with no Spanish only
 * punctuation or letters. A close call can be settled by a matched policy phrase (see the answer orchestrator).
 */
export function detectLanguageDetail(text: string): { language: "en" | "es"; close: boolean } {
  if (/[¿¡ñÑ]/.test(text)) return { language: "es", close: false };
  const words = text.toLowerCase().normalize("NFC").match(/[\p{L}]+/gu) ?? [];
  let es = 0;
  let en = 0;
  for (const w of words) {
    if (SPANISH_WORDS.has(w)) es += 1;
    if (ENGLISH_WORDS.has(w)) en += 1;
    if (/[áéíóú]/.test(w)) es += 1;
  }
  return { language: es > en ? "es" : "en", close: Math.abs(es - en) <= 1 };
}
