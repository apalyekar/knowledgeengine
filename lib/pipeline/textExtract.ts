import { INGEST_COPY } from "@/lib/copy/ingest";

/** A user facing reason the pipeline stopped. The message is the copy shown on the step. */
export class IngestStop extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IngestStop";
  }
}

export const MAX_BYTES = 5 * 1024 * 1024;
export const MAX_PAGES = 5;
export const MAX_WORDS = 15_000;
const WORDS_PER_PAGE = 500;
/** A PDF with fewer characters than this across all pages is treated as having no text layer. */
const MIN_PDF_CHARS = 20;

export type FileInput = { name: string; bytes: Uint8Array };

export function fileType(name: string): "txt" | "md" | "docx" | "pdf" | null {
  const ext = name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  return ext === "txt" || ext === "md" || ext === "docx" || ext === "pdf" ? ext : null;
}

export const countWords = (text: string) => text.split(/\s+/).filter(Boolean).length;

async function readDocx(bytes: Uint8Array): Promise<string> {
  const mammoth = (await import("mammoth")).default;
  const { value } = await mammoth.extractRawText({ buffer: Buffer.from(bytes) });
  return value;
}

async function readPdf(bytes: Uint8Array): Promise<{ text: string; pages: number }> {
  const { PDFParse } = await import("pdf-parse");
  const parser = new PDFParse({ data: new Uint8Array(bytes) });
  try {
    const info = await parser.getInfo();
    if (info.total > MAX_PAGES) throw new IngestStop(INGEST_COPY.overPages);
    const result = await parser.getText();
    return { text: result.text, pages: info.total };
  } finally {
    await parser.destroy().catch(() => {});
  }
}

/**
 * Reads the text of an uploaded file. Throws IngestStop with the copy from spec 7.4a and 10 when the file
 * cannot be used. Pages come from the PDF, or are estimated from words for other types.
 */
export async function extractText(file: FileInput): Promise<{ text: string; pages: number }> {
  if (file.bytes.byteLength > MAX_BYTES) throw new IngestStop(INGEST_COPY.overSize);
  const type = fileType(file.name);
  if (!type) throw new IngestStop(INGEST_COPY.unsupported);

  let text: string;
  let pages: number | undefined;
  try {
    if (type === "pdf") ({ text, pages } = await readPdf(file.bytes));
    else if (type === "docx") text = await readDocx(file.bytes);
    else text = new TextDecoder("utf-8").decode(file.bytes);
  } catch (e) {
    if (e instanceof IngestStop) throw e;
    throw new IngestStop(INGEST_COPY.cannotOpen);
  }

  text = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const trimmed = text.trim();
  if (type === "pdf" && trimmed.replace(/\s+/g, "").length < MIN_PDF_CHARS) throw new IngestStop(INGEST_COPY.scanned);
  if (!trimmed) throw new IngestStop(INGEST_COPY.empty);

  const words = countWords(trimmed);
  if (words > MAX_WORDS) throw new IngestStop(INGEST_COPY.overWords);
  const finalPages = pages ?? Math.max(1, Math.ceil(words / WORDS_PER_PAGE));
  if (finalPages > MAX_PAGES) throw new IngestStop(INGEST_COPY.overPages);
  return { text, pages: finalPages };
}
