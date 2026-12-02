import { GOVERNANCE_COPY } from "@/lib/copy/governance";
import { EDITOR, SOURCE_BADGES, UNIT_BADGES } from "@/lib/copy/studio";
import { editUnit } from "@/lib/governance/workflow";
import { fileTitle } from "@/lib/studio/format";
import { failBatch, retryBatch, type JobView } from "@/lib/studio/ingestJobs";
import { MAX_UNIT_TITLE_CHARS } from "@/lib/studio/limits";
import { mergedIds, sourceBadge, unitBadge } from "@/lib/studio/status";
import { ACTORS, getUnit, setup, unit } from "../governance/helpers";

describe("ingest card names", () => {
  it("uses the sample's name, or the file name without its extension, hyphens or underscores", () => {
    expect(fileTitle("vendor-faq.md")).toBe("Vendor FAQ");
    expect(fileTitle("rx-pricing.md")).toBe("Rx pricing");
    expect(fileTitle("my_plan-notes.v2.docx")).toBe("My plan notes.v2");
    expect(fileTitle(".md")).toBe("Untitled");
    for (const name of ["a-b-c.pdf", "x\u2013y.txt"]) expect(fileTitle(name)).not.toMatch(/[-\u2010-\u2015]/);
  });
});

describe("a failed upload request", () => {
  const queued = (i: number): JobView => ({ key: `b:${i}`, id: "", fileName: `f${i}.md`, steps: [], status: "pending", queued: true, batch: "b" });

  it("marks the batch as not sent, then queues it again for a retry", () => {
    const failed = failBatch([queued(0), queued(1), { ...queued(2), batch: "other" }], "b");
    expect(failed.map((j) => Boolean(j.sendFailed))).toEqual([true, true, false]);
    expect(failed.filter((j) => j.batch === "b").every((j) => !j.queued)).toBe(true);
    const again = retryBatch(failed, "b");
    expect(again.filter((j) => j.batch === "b").every((j) => j.queued && !j.sendFailed)).toBe(true);
  });
});

describe("source badge", () => {
  it("says Ready once every unit's checks pass, even if the ingest ended with a warning", () => {
    expect(sourceBadge("needs_attention", { checked: 3, fails: 0, warns: 0 }).label).toBe(SOURCE_BADGES.ready);
    expect(sourceBadge("needs_attention", { checked: 3, fails: 0, warns: 1 }).label).toBe(SOURCE_BADGES.needs_attention);
    expect(sourceBadge("needs_attention", { checked: 0, fails: 0, warns: 0 }).label).toBe(SOURCE_BADGES.needs_attention);
    expect(sourceBadge("needs_attention").label).toBe(SOURCE_BADGES.needs_attention);
  });
});

describe("unit title length", () => {
  it(`refuses a title over ${MAX_UNIT_TITLE_CHARS} characters with a plain message`, async () => {
    const wsId = await setup({ a1: unit() });
    await expect(editUnit(wsId, "a1", ACTORS.priya, { title: "x".repeat(MAX_UNIT_TITLE_CHARS + 1) })).rejects.toMatchObject({
      status: 400,
      message: GOVERNANCE_COPY.titleTooLong(MAX_UNIT_TITLE_CHARS),
    });
    const ok = await editUnit(wsId, "a1", ACTORS.priya, { title: "y".repeat(MAX_UNIT_TITLE_CHARS) });
    expect(ok.title).toHaveLength(MAX_UNIT_TITLE_CHARS);
    expect((await getUnit(wsId, "a1")).title).toHaveLength(MAX_UNIT_TITLE_CHARS);
  });
});

describe("editor note and piece badges (review fix round)", () => {
  const base = { approvers: ["a reviewer", "Legal"], publishedVersion: null };
  it("says only what is true for each state and role", () => {
    const readOnly = (status: "draft" | "in_review" | "changes_requested" | "approved" | "retired") => EDITOR.verbatimNote({ ...base, mode: "readOnly", status });
    for (const s of ["draft", "changes_requested", "retired"] as const) expect(readOnly(s)).not.toContain("approved wording");
    expect(readOnly("draft")).toContain("only the Author can change");
    expect(readOnly("retired")).toContain("retired");
    expect(readOnly("in_review")).toContain("waiting for approval");
    expect(readOnly("approved")).toContain("approved wording");
    expect(readOnly("approved")).toContain("Nothing from this unit is served");
    expect(EDITOR.verbatimNote({ ...base, mode: "locked", status: "approved", publishedVersion: 2 })).toContain("Channels keep serving version 2");
  });

  it("labels a merged piece Merged and a removed one Retired, apart from removed documents", () => {
    const retired = { status: "retired" as const, servingState: "live" as const, published: null, version: 1 };
    expect(unitBadge(retired, null, true).label).toBe(UNIT_BADGES.merged);
    expect(unitBadge(retired).label).toBe(UNIT_BADGES.retired);
    expect(UNIT_BADGES.retired).toBe("Retired");
    expect(SOURCE_BADGES.retired).toBe("Removed");
    expect(mergedIds([{ canonicalOf: ["a", "b"] }, { canonicalOf: null }])).toEqual(new Set(["a", "b"]));
  });
});
