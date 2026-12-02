import { splitSections } from "@/lib/pipeline/sections";

const RX = `# Prescription pricing

Members pay a copay set by the tier.

## Mail order

A 90 day supply costs two copays.

PRIOR AUTHORIZATION

Some drugs need approval first.

1. Refill steps

1. Open the app.
2. Choose the drug.
`;

describe("splitSections", () => {
  it("starts sections at headings, ALL CAPS lines and numbered headings, with stable ids", () => {
    const s = splitSections(RX);
    expect(s.map((x) => x.id)).toEqual(["s1", "s2", "s3", "s4"]);
    expect(s.map((x) => x.heading)).toEqual(["Prescription pricing", "Mail order", "PRIOR AUTHORIZATION", "Refill steps"]);
  });

  it("does not treat numbered list steps as headings", () => {
    const s = splitSections(RX);
    expect(s[3].text).toContain("1. Open the app.");
  });

  it("is deterministic and hashes normalized text", () => {
    const a = splitSections(RX);
    const b = splitSections(RX.replace(/\n/g, "\r\n"));
    expect(a.map((x) => x.hash)).toEqual(b.map((x) => x.hash));
    expect(a[0].hash).toMatch(/^[0-9a-f]{64}$/);
    expect(a[0].hash).not.toBe(a[1].hash);
    expect(splitSections(RX)).toEqual(a);
  });

  it("changes only the hash of the edited section", () => {
    const a = splitSections(RX);
    const b = splitSections(RX.replace("two copays", "three copays"));
    expect(b.map((x, i) => x.hash === a[i].hash)).toEqual([true, false, true, true]);
  });

  it("keeps offsets inside the text", () => {
    for (const s of splitSections(RX)) {
      expect(RX.slice(s.startOffset, s.endOffset).trim()).toBe(s.text);
    }
  });

  it("returns one section for text without headings", () => {
    const s = splitSections("Just a paragraph of text.");
    expect(s).toHaveLength(1);
    expect(s[0].id).toBe("s1");
  });

  it("returns nothing for blank text", () => {
    expect(splitSections("  \n ")).toEqual([]);
  });
});
