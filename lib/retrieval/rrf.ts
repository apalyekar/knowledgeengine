/** Reciprocal rank fusion: each list contributes 1 / (k + rank) per item, rank starting at 1. */
export function rrf(lists: { id: string }[][], k = 60): { id: string; score: number }[] {
  const scores = new Map<string, number>();
  const first = new Map<string, number>();
  let order = 0;
  for (const list of lists) {
    list.forEach((item, i) => {
      scores.set(item.id, (scores.get(item.id) ?? 0) + 1 / (k + i + 1));
      if (!first.has(item.id)) first.set(item.id, order++);
    });
  }
  return [...scores]
    .map(([id, score]) => ({ id, score }))
    .sort((a, b) => b.score - a.score || (first.get(a.id) ?? 0) - (first.get(b.id) ?? 0));
}
