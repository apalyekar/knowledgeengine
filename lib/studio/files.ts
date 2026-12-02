/** Client side limits, mirroring the ingest API (lib/pipeline/batch.ts and textExtract.ts). */
export const MAX_FILES = 10;
export const MAX_BYTES = 5 * 1024 * 1024;
export const ACCEPTED_EXTENSIONS = ["txt", "md", "docx", "pdf"] as const;
export const ACCEPT_ATTRIBUTE = ACCEPTED_EXTENSIONS.map((e) => `.${e}`).join(",");

export type SkipReason = "unsupported" | "oversize" | "overLimit";
export type Triage<F> = { accepted: F[]; skipped: { file: F; reason: SkipReason }[] };

export function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
}

/**
 * Splits a selection into the files to upload and the ones skipped, with the reason. Unsupported and
 * oversize files are skipped first, then anything past the tenth accepted file.
 */
export function triageFiles<F extends { name: string; size: number }>(files: readonly F[]): Triage<F> {
  const accepted: F[] = [];
  const skipped: Triage<F>["skipped"] = [];
  for (const file of files) {
    if (!(ACCEPTED_EXTENSIONS as readonly string[]).includes(extensionOf(file.name))) {
      skipped.push({ file, reason: "unsupported" });
    } else if (file.size > MAX_BYTES) {
      skipped.push({ file, reason: "oversize" });
    } else if (accepted.length >= MAX_FILES) {
      skipped.push({ file, reason: "overLimit" });
    } else {
      accepted.push(file);
    }
  }
  return { accepted, skipped };
}

/** Minimal shape of DataTransferItem used to spot a dropped folder. */
type DropItem = { kind: string; webkitGetAsEntry?: () => { isDirectory: boolean } | null };

/** True when any dropped item is a folder. Browsers expose folders only through the entry API. */
export function droppedFolder(items: ArrayLike<DropItem> | null | undefined): boolean {
  if (!items) return false;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item.kind !== "file") continue;
    if (item.webkitGetAsEntry?.()?.isDirectory) return true;
  }
  return false;
}

/**
 * Splits a streamed NDJSON body into parsed values. Feed it decoded chunks; a partial last line waits for
 * the next chunk. Lines that are not valid JSON are dropped.
 */
export function ndjsonParser<T>() {
  let buffer = "";
  const parse = (line: string): T[] => {
    const trimmed = line.trim();
    if (!trimmed) return [];
    try {
      return [JSON.parse(trimmed) as T];
    } catch {
      return [];
    }
  };
  return {
    push(chunk: string): T[] {
      buffer += chunk;
      const parts = buffer.split("\n");
      buffer = parts.pop() ?? "";
      return parts.flatMap(parse);
    },
    flush(): T[] {
      const rest = buffer;
      buffer = "";
      return parse(rest);
    },
  };
}
