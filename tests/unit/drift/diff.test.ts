import { readFileSync } from "node:fs";
import path from "node:path";
import { diffSections, pairSections, similarity } from "@/lib/drift/diff";
import { splitSections } from "@/lib/pipeline/sections";

const read = (f: string) => readFileSync(path.join(process.cwd(), "seed", "sources", f), "utf8");

describe("diffSections", () => {
  it("v1 against v2 of the Rx explainer: the tier table and the disclaimer changed, nothing added or removed", () => {
    const a = splitSections(read("rx-pricing.md"));
    const b = splitSections(read("rx-pricing-v2.md"));
    const d = diffSections(a, b);
    const heading = (id: string) => a.find((s) => s.id === id)!.heading;
    expect(d.changed.map(heading)).toEqual(["Copay by tier", "Quoting a price"]);
    expect(d.added).toEqual([]);
    expect(d.removed).toEqual([]);
  });

  it("identical versions have no changes", () => {
    const a = splitSections(read("rx-pricing.md"));
    expect(diffSections(a, splitSections(read("rx-pricing.md")))).toEqual({ changed: [], added: [], removed: [] });
  });

  it("pairs a moved section by heading even though its positional id changed", () => {
    const a = splitSections("# A\n\nAlpha text here.\n\n# B\n\nBeta text here.\n");
    const b = splitSections("# B\n\nBeta text here.\n\n# A\n\nAlpha text changed.\n");
    const d = pairSections(a, b);
    expect(d.removed).toEqual([]);
    expect(d.added).toEqual([]);
    // Old s1 (A) changed; old s2 (B) moved but kept its text.
    expect(d.changed).toEqual(["s1"]);
    expect(d.pairs.find((p) => p.before.id === "s2")!.after.id).toBe("s1");
  });

  it("pairs a renamed heading by text similarity, and reports unmatched sections as added and removed", () => {
    const a = splitSections("# Refill rules\n\nRefills are ready two days after the request is made.\n\n# Old notes\n\nNothing in common.\n");
    const b = splitSections(
      "# How refills work\n\nRefills are ready three days after the request is made.\n\n# Brand new\n\nCompletely different words appear.\n",
    );
    const d = pairSections(a, b);
    expect(d.changed).toEqual(["s1"]);
    expect(d.removed).toEqual(["s2"]);
    expect(d.added).toEqual(["s2"]);
  });

  it("similarity is word overlap", () => {
    expect(similarity("a b c", "a b c")).toBe(1);
    expect(similarity("a b", "c d")).toBe(0);
  });
});
