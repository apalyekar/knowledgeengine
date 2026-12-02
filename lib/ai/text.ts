/** Lowercased word tokens, accents kept, shared by the fakes. */
export function tokens(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}
