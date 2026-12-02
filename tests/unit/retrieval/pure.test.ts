import { bm25 } from "@/lib/retrieval/bm25";
import { rrf } from "@/lib/retrieval/rrf";

describe("bm25", () => {
  const docs = [
    { id: "refill", text: "Refilling an existing prescription. Ask the member to refill online or by phone." },
    { id: "tiers", text: "Understanding drug tiers and copays for each tier." },
    { id: "mail", text: "Mail order delivery takes about ten days." },
  ];

  it("ranks the refill doc first for a refill question", () => {
    const hits = bm25(docs, "How do I refill?", 3);
    expect(hits[0].id).toBe("refill");
    expect(hits.every((h) => h.score > 0)).toBe(true);
  });

  it("folds accents so cuánto and cuanto match", () => {
    const d = [
      { id: "a", text: "Cuánto cuesta el copago" },
      { id: "b", text: "Otro tema" },
    ];
    expect(bm25(d, "cuanto cuesta", 2).map((h) => h.id)).toEqual(["a"]);
    expect(bm25(d, "cuánto", 2).map((h) => h.id)).toEqual(["a"]);
  });

  it("ignores stopwords and respects k", () => {
    expect(bm25(docs, "the of and", 3)).toEqual([]);
    expect(bm25(docs, "tiers refill mail", 2)).toHaveLength(2);
  });
});

describe("rrf", () => {
  it("puts an item found by both lists first", () => {
    const out = rrf([[{ id: "a" }, { id: "b" }], [{ id: "b" }, { id: "c" }]]);
    expect(out.map((o) => o.id)).toEqual(["b", "a", "c"]);
    expect(out[0].score).toBeCloseTo(1 / 62 + 1 / 61);
  });
});
