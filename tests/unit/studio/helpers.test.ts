import { CHECK_LABELS } from "@/lib/copy/checks";
import { orderChecks, parseDuplicateEvidence, presentCheck } from "@/lib/studio/checks";
import { diffText, hasChanges } from "@/lib/studio/diff";
import { droppedFolder, MAX_BYTES, ndjsonParser, triageFiles } from "@/lib/studio/files";
import { filterLibrary, parseFilters } from "@/lib/studio/library";
import { unit } from "../governance/helpers";

describe("diffText", () => {
  it("marks added and removed words and joins back into both texts", () => {
    const parts = diffText("Tier 2 costs $10 a month.", "Tier 2 costs $15 a month.");
    expect(parts.filter((p) => p.kind === "removed").map((p) => p.text.trim())).toEqual(["$10"]);
    expect(parts.filter((p) => p.kind === "added").map((p) => p.text.trim())).toEqual(["$15"]);
    expect(parts.filter((p) => p.kind !== "added").map((p) => p.text).join("")).toBe("Tier 2 costs $10 a month.");
    expect(parts.filter((p) => p.kind !== "removed").map((p) => p.text).join("")).toBe("Tier 2 costs $15 a month.");
  });

  it("reports no changes for equal texts and handles empty sides", () => {
    expect(hasChanges(diffText("same text", "same text"))).toBe(false);
    expect(diffText("", "")).toEqual([]);
    expect(diffText("", "new")).toEqual([{ kind: "added", text: "new" }]);
  });

  it("falls back to whole lines for very long texts", () => {
    const a = Array.from({ length: 3000 }, (_, i) => `word${i}`).join(" ");
    const b = `${a} extra`;
    const parts = diffText(a, b);
    expect(parts.filter((p) => p.kind !== "removed").map((p) => p.text).join("")).toBe(b);
  });
});

describe("triageFiles", () => {
  it("skips unsupported and oversize files and anything past ten", () => {
    const files = [
      { name: "a.docx", size: 10 },
      { name: "b.PDF", size: 10 },
      { name: "c.png", size: 10 },
      { name: "big.md", size: MAX_BYTES + 1 },
      ...Array.from({ length: 10 }, (_, i) => ({ name: `n${i}.txt`, size: 1 })),
    ];
    const { accepted, skipped } = triageFiles(files);
    expect(accepted).toHaveLength(10);
    expect(accepted.map((f) => f.name).slice(0, 2)).toEqual(["a.docx", "b.PDF"]);
    expect(skipped.map((s) => [s.file.name, s.reason])).toEqual([
      ["c.png", "unsupported"],
      ["big.md", "oversize"],
      ["n8.txt", "overLimit"],
      ["n9.txt", "overLimit"],
    ]);
  });

  it("spots a dropped folder only through a directory entry", () => {
    expect(droppedFolder([{ kind: "file", webkitGetAsEntry: () => ({ isDirectory: true }) }])).toBe(true);
    expect(droppedFolder([{ kind: "file", webkitGetAsEntry: () => ({ isDirectory: false }) }])).toBe(false);
    expect(droppedFolder([{ kind: "string" }])).toBe(false);
    expect(droppedFolder(null)).toBe(false);
  });
});

describe("ndjsonParser", () => {
  it("parses lines split across chunks and drops broken lines", () => {
    const p = ndjsonParser<{ n: number }>();
    expect(p.push('{"n":1}\n{"n"')).toEqual([{ n: 1 }]);
    expect(p.push(':2}\nnot json\n')).toEqual([{ n: 2 }]);
    expect(p.push('{"n":3}')).toEqual([]);
    expect(p.flush()).toEqual([{ n: 3 }]);
  });
});

describe("presentCheck", () => {
  const titles = { sources: { "rx-pricing": "Rx pricing" }, units: { u2: "Pricing disclaimer" } };

  it("maps source slugs to titles and never passes raw evidence through", () => {
    const out = presentCheck(
      { check: "sourceOfRecord", status: "pass", detail: "Linked.", evidence: "rx-pricing, unknown-source" }, // copy-lint-ignore
      titles,
    );
    expect(out).toEqual({ check: "sourceOfRecord", label: CHECK_LABELS.sourceOfRecord, status: "pass", detail: "Linked.", sources: ["Rx pricing"] });
    expect(JSON.stringify(out)).not.toContain("rx-pricing"); // copy-lint-ignore
  });

  it("parses duplicate evidence and names the other unit", () => {
    const evidence = JSON.stringify({ otherUnitId: "u2", cosine: 0.9, kind: "near_duplicate", difference: "wording_only", diff: { a: "x", b: "y" } });
    const out = presentCheck({ check: "duplicates", status: "warn", detail: "Close.", evidence }, titles);
    expect(out.duplicate).toMatchObject({ otherUnitId: "u2", otherTitle: "Pricing disclaimer", diff: { a: "x", b: "y" } });
    expect(parseDuplicateEvidence("not json")).toBeNull();
    expect(parseDuplicateEvidence(JSON.stringify({ otherUnitId: "u2" }))).toBeNull();
  });

  it("orders results by the standard check order", () => {
    const ordered = orderChecks([{ check: "reviewDate" }, { check: "phi" }, { check: "other" }, { check: "duplicates" }]);
    expect(ordered.map((r) => r.check)).toEqual(["phi", "duplicates", "reviewDate", "other"]);
  });
});

describe("library filters", () => {
  const pub = {
    version: 1,
    title: "Copays",
    summary: "s",
    body: { type: "article" as const, sections: [{ heading: "Tiers", text: "Tier 1 is cheapest." }] },
    searchText: "",
    embedding: [],
    publishedAt: "2026-01-01T00:00:00.000Z",
    publishedBy: "marcus",
  };
  const units = [
    { ...unit({ status: "approved", published: pub, servingState: "live", retrievable: true }), id: "live" },
    { ...unit({ status: "retired", published: pub, servingState: "live" }), id: "retired" },
    { ...unit({ status: "draft", type: "task", kb: "member_services", body: { type: "task", trigger: "t", inputs: [], steps: [] } }), id: "draft" },
  ];

  it("shows consumers published, non retired units by default, and everyone else every state", () => {
    expect(filterLibrary(units, parseFilters({}, true)).map((u) => u.id)).toEqual(["live"]);
    expect(filterLibrary(units, parseFilters({}, false))).toHaveLength(3);
    expect(filterLibrary(units, parseFilters({ status: "published" }, false)).map((u) => u.id)).toEqual(["live"]);
  });

  it("lets non consumers see every state and limits consumers to published views", () => {
    expect(filterLibrary(units, parseFilters({ status: "all" }, false))).toHaveLength(3);
    expect(filterLibrary(units, parseFilters({ status: "retired" }, false)).map((u) => u.id)).toEqual(["retired"]);
    expect(parseFilters({ status: "retired" }, true).status).toBe("published");
    expect(parseFilters({ status: "bogus" }, false).status).toBe("all");
    expect(parseFilters({ status: "changes_requested" }, false).status).toBe("changes_requested");
    expect(parseFilters({ status: "changes_requested" }, true).status).toBe("published");
  });

  it("filters by knowledge base, type and search terms", () => {
    expect(filterLibrary(units, parseFilters({ status: "all", kb: "member_services" }, false)).map((u) => u.id)).toEqual(["draft"]);
    expect(filterLibrary(units, parseFilters({ status: "all", type: "task" }, false)).map((u) => u.id)).toEqual(["draft"]);
    expect(filterLibrary(units, parseFilters({ q: "cheapest tier", status: "published" }, false)).map((u) => u.id)).toEqual(["live"]);
    expect(filterLibrary(units, parseFilters({ q: "nothing matches" }, false))).toEqual([]);
  });
});
