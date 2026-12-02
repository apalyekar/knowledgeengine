import { CLASS_LABELS, INGEST_SCREEN, KB_LABELS, LANGUAGE_LABELS, STUDIO_COMMON, TYPE_LABELS } from "@/lib/copy/studio";
import type { Unit } from "@/lib/domain/schemas";

/** The sample documents' file names (lib/pipeline/samples.ts) and their display names. */
const SAMPLE_TITLES: Record<string, string> = {
  "rx-pricing.md": INGEST_SCREEN.samples.rx.label,
  "refill-procedure.md": INGEST_SCREEN.samples.refill.label,
  "call-scripts.md": INGEST_SCREEN.samples.scripts.label,
  "vendor-faq.md": INGEST_SCREEN.samples.vendorFaq.label,
};

/**
 * A readable name for an uploaded file, used for the ingest card and the new source's title: the sample's name,
 * or the file name without its extension, with hyphens and underscores as spaces and a capital first letter.
 */
export function fileTitle(fileName: string): string {
  const sample = SAMPLE_TITLES[fileName];
  if (sample) return sample;
  const t = fileName.replace(/\.[^.]+$/, "").replace(/[-_\u2010-\u2015]+/g, " ").replace(/\s+/g, " ").trim() || STUDIO_COMMON.untitled;
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** One line description of a unit: type, class when regulated, knowledge base, language and version. */
export function unitMeta(unit: Pick<Unit, "type" | "regulatedClass" | "kb" | "language" | "version">): string {
  return [
    TYPE_LABELS[unit.type],
    unit.regulatedClass !== "none" ? CLASS_LABELS[unit.regulatedClass] : "",
    KB_LABELS[unit.kb],
    LANGUAGE_LABELS[unit.language],
    STUDIO_COMMON.versionLong(unit.version),
  ]
    .filter(Boolean)
    .join(", ");
}
