import { createHash } from "node:crypto";

/** The only normalization applied to approved verbatim text: Unicode NFC and CRLF to LF. Nothing else. */
export function normalizeVerbatim(text: string): string {
  return text.normalize("NFC").replace(/\r\n/g, "\n");
}

/** SHA 256 (hex) of the normalized lines joined with a newline. */
export function hashVerbatim(lines: string[]): string {
  return createHash("sha256").update(lines.map(normalizeVerbatim).join("\n"), "utf8").digest("hex");
}
