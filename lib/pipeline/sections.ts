import { createHash } from "node:crypto";
import type { Section } from "@/lib/domain/schemas";

const MD_HEADING = /^#{1,6}\s+(.+?)\s*#*\s*$/;
const NUMBERED = /^\d+(?:\.\d+)*[.)]?\s+(\S.*)$/;

/** Short, unpunctuated numbered lines are headings. Full sentences and list steps are not. */
function numberedHeading(line: string): string | null {
  const m = NUMBERED.exec(line);
  if (!m) return null;
  const rest = m[1].trim();
  if (rest.length > 70 || /[.,;:!?]$/.test(rest) || rest.split(/\s+/).length > 8) return null;
  return rest;
}

function allCapsHeading(line: string): string | null {
  const t = line.trim();
  if (t.length > 80 || (t.match(/\p{L}/gu)?.length ?? 0) < 3) return null;
  if (t !== t.toUpperCase() || t === t.toLowerCase()) return null;
  return /[.,;:]$/.test(t) ? null : t;
}

function headingOf(line: string): string | null {
  const t = line.trim();
  if (!t) return null;
  const md = MD_HEADING.exec(t);
  if (md) return md[1];
  return numberedHeading(t) ?? allCapsHeading(t);
}

export function hashText(text: string): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  return createHash("sha256").update(normalized).digest("hex");
}

/**
 * Splits text into sections that start at `#` headings, short numbered headings or ALL CAPS lines.
 * Ids are s1..sN in document order. The hash covers whitespace normalized text, so reflowing a
 * paragraph does not count as a change. Text before the first heading becomes an "Overview" section.
 */
export function splitSections(text: string): Section[] {
  const starts: { offset: number; heading: string | null }[] = [];
  let offset = 0;
  for (const line of text.split("\n")) {
    const heading = headingOf(line.replace(/\r$/, ""));
    if (heading !== null) starts.push({ offset, heading });
    offset += line.length + 1;
  }
  const firstOffset = starts[0]?.offset ?? text.length;
  if ((starts.length === 0 || firstOffset > 0) && text.slice(0, firstOffset).trim()) {
    starts.unshift({ offset: 0, heading: null });
  }
  return starts.map((s, i) => {
    const end = i + 1 < starts.length ? starts[i + 1].offset : text.length;
    const slice = text.slice(s.offset, end);
    const lead = slice.length - slice.trimStart().length;
    const sectionText = slice.trim();
    return {
      id: `s${i + 1}`,
      heading: s.heading ?? "Overview",
      text: sectionText,
      hash: hashText(sectionText),
      startOffset: s.offset + lead,
      endOffset: s.offset + lead + sectionText.length,
    };
  });
}
