const K1 = 1.2;
const B = 0.75;

const EN_STOPWORDS = [
  "a", "an", "the", "and", "or", "but", "if", "of", "to", "in", "on", "at", "by", "for", "with", "from", "as", "is",
  "are", "was", "were", "be", "been", "am", "do", "does", "did", "doing", "have", "has", "had", "i", "me", "my", "we",
  "our", "you", "your", "he", "she", "it", "its", "they", "them", "their", "this", "that", "these", "those", "what",
  "which", "who", "how", "when", "where", "why", "can", "could", "should", "would", "will", "not", "no", "so", "than",
  "then", "there", "about", "into", "up", "out", "s",
];
const ES_STOPWORDS = [
  "el", "la", "los", "las", "un", "una", "unos", "unas", "y", "o", "pero", "si", "de", "del", "al", "a", "en", "por",
  "para", "con", "sin", "sobre", "es", "son", "era", "ser", "esta", "estan", "estoy", "ha", "han", "he", "hay", "yo",
  "me", "mi", "mis", "nosotros", "nuestro", "tu", "tus", "usted", "ustedes", "su", "sus", "lo", "le", "les", "se", "que",
  "quien", "como", "cuando", "donde", "porque", "puedo", "puede", "debo", "debe", "no", "mas", "este", "ese", "esto",
  "eso", "muy", "ya",
];
const STOPWORDS = new Set([...EN_STOPWORDS, ...ES_STOPWORDS]);

/** Lowercase, accents folded, stopwords dropped. "Cuánto" and "cuanto" become the same term. */
export function bm25Terms(text: string): string[] {
  const folded = text.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase();
  return (folded.match(/[\p{L}\p{N}]+/gu) ?? []).filter((t) => !STOPWORDS.has(t));
}

/** Okapi BM25 (k1 1.2, b 0.75) over the given documents. Only documents that match a query term are returned. */
export function bm25(docs: { id: string; text: string }[], query: string, k: number): { id: string; score: number }[] {
  const terms = [...new Set(bm25Terms(query))];
  if (terms.length === 0 || docs.length === 0 || k <= 0) return [];
  const tokenised = docs.map((d) => bm25Terms(d.text));
  const avgLen = tokenised.reduce((n, t) => n + t.length, 0) / docs.length || 1;
  const df = new Map<string, number>();
  const tfs = tokenised.map((toks) => {
    const tf = new Map<string, number>();
    for (const t of toks) tf.set(t, (tf.get(t) ?? 0) + 1);
    for (const t of tf.keys()) df.set(t, (df.get(t) ?? 0) + 1);
    return tf;
  });
  const n = docs.length;
  const scored = docs.map((d, i) => {
    let score = 0;
    for (const term of terms) {
      const f = tfs[i].get(term) ?? 0;
      if (f === 0) continue;
      const idf = Math.log(1 + (n - (df.get(term) ?? 0) + 0.5) / ((df.get(term) ?? 0) + 0.5));
      score += (idf * f * (K1 + 1)) / (f + K1 * (1 - B + (B * tokenised[i].length) / avgLen));
    }
    return { id: d.id, score };
  });
  return scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, k);
}
