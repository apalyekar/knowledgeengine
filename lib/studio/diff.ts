export type DiffPart = { kind: "same" | "added" | "removed"; text: string };

/** Above this many token pairs the diff falls back to whole lines, so a long unit never stalls the page. */
const MAX_CELLS = 2_000_000;

const words = (s: string) => s.split(/(\s+)/).filter((t) => t !== "");
const lines = (s: string) => s.split(/(?<=\n)/).filter((t) => t !== "");

function lcsDiff(a: string[], b: string[]): DiffPart[] {
  const n = a.length;
  const m = b.length;
  // Suffix LCS lengths, one row per token of a.
  const table: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const out: DiffPart[] = [];
  const push = (kind: DiffPart["kind"], text: string) => {
    const last = out[out.length - 1];
    if (last && last.kind === kind) last.text += text;
    else out.push({ kind, text });
  };
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      push("same", a[i]);
      i++;
      j++;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      push("removed", a[i++]);
    } else {
      push("added", b[j++]);
    }
  }
  while (i < n) push("removed", a[i++]);
  while (j < m) push("added", b[j++]);
  return out;
}

/**
 * Word level diff from `before` to `after`, keeping whitespace so the parts join back into either text.
 * Long texts are compared line by line instead.
 */
export function diffText(before: string, after: string): DiffPart[] {
  if (before === after) return before ? [{ kind: "same", text: before }] : [];
  const a = words(before);
  const b = words(after);
  if (a.length * b.length <= MAX_CELLS) return lcsDiff(a, b);
  const la = lines(before);
  const lb = lines(after);
  if (la.length * lb.length <= MAX_CELLS) return lcsDiff(la, lb);
  return [
    { kind: "removed", text: before },
    { kind: "added", text: after },
  ];
}

export const hasChanges = (parts: DiffPart[]) => parts.some((p) => p.kind !== "same");
