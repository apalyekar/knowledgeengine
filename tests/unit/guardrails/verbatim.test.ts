import { hashVerbatim, normalizeVerbatim } from "@/lib/guardrails/verbatim";

describe("verbatim hashing", () => {
  const line = "Precios “sujetos” a cambio.";
  it("treats CRLF and LF alike", () => {
    expect(hashVerbatim([`${line}\r\nMás.`])).toBe(hashVerbatim([`${line}\nMás.`]));
  });
  it("differs with a trailing space", () => {
    expect(hashVerbatim([`${line} `])).not.toBe(hashVerbatim([line]));
  });
  it("treats NFD and NFC alike", () => {
    expect(hashVerbatim(["é"])).toBe(hashVerbatim(["é"]));
  });
  it("changes nothing else", () => {
    expect(normalizeVerbatim("  A \t“b”  ")).toBe("  A \t“b”  ");
  });
  it("returns a 64 char hex digest", () => {
    expect(hashVerbatim(["x", "y"])).toMatch(/^[0-9a-f]{64}$/);
  });
});
