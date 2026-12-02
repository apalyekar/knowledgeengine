import { SOURCE_BADGES, UNIT_BADGES } from "@/lib/copy/studio";
import { currentStage, servingBadge, sourceBadge, stageStates, unitBadge } from "@/lib/studio/status";
import { unit } from "../governance/helpers";

const published = (version: number) => ({
  version,
  title: "t",
  summary: "s",
  body: { type: "article" as const, sections: [] },
  searchText: "t",
  embedding: [],
  publishedAt: "2026-01-01T00:00:00.000Z",
  publishedBy: "marcus",
});

describe("unitBadge", () => {
  it("shows Retired for a retired unit even though its serving state is still live", () => {
    const u = unit({ status: "retired", published: published(1), servingState: "live", retrievable: false });
    expect(unitBadge(u)).toEqual({ tone: "draft", label: UNIT_BADGES.retired });
    expect(servingBadge(u)).toEqual({ tone: "draft", label: UNIT_BADGES.retired });
  });

  it("shows Live or Stale for an approved unit whose current version is published", () => {
    expect(unitBadge(unit({ status: "approved", published: published(1), servingState: "live" })).label).toBe(UNIT_BADGES.live);
    expect(unitBadge(unit({ status: "approved", published: published(1), servingState: "stale" }))).toEqual({
      tone: "stale",
      label: UNIT_BADGES.stale,
    });
  });

  it("shows Approved when the approved version is not published yet", () => {
    expect(unitBadge(unit({ status: "approved", version: 2, published: published(1), servingState: "live" })).label).toBe(
      UNIT_BADGES.approved,
    );
  });

  it("names the waiting approver for a unit in review", () => {
    const u = unit({ status: "in_review" });
    expect(unitBadge(u, "peer").label).toBe(UNIT_BADGES.inReview);
    expect(unitBadge(u, "legal")).toEqual({ tone: "legal", label: UNIT_BADGES.awaitingLegal });
    expect(unitBadge(u, "clinical")).toEqual({ tone: "clinical", label: UNIT_BADGES.awaitingClinical });
  });

  it("shows a draft working copy as Draft even while an older version is live", () => {
    expect(unitBadge(unit({ status: "draft", version: 2, published: published(1), servingState: "live" })).label).toBe(UNIT_BADGES.draft);
    expect(unitBadge(unit({ status: "changes_requested" })).tone).toBe("warning");
  });
});

describe("sourceBadge", () => {
  it("maps every source status to a tone and a word", () => {
    expect(sourceBadge("needs_attention")).toEqual({ tone: "warning", label: SOURCE_BADGES.needs_attention });
    expect(sourceBadge("ready").tone).toBe("success");
    expect(sourceBadge("ingesting").tone).toBe("info");
    expect(sourceBadge("retired").tone).toBe("draft");
  });
});

describe("stage progress", () => {
  it("finds the first stage without an approval", () => {
    expect(currentStage(["peer", "legal"], { peer: { decision: "approved" } })).toBe("legal");
    expect(currentStage(["peer", "legal"], { peer: { decision: "approved" }, legal: { decision: "approved" } })).toBeNull();
    expect(currentStage(["peer"], {})).toBe("peer");
  });

  it("marks done, current, returned and upcoming stages", () => {
    expect(stageStates(["peer", "clinical", "legal"], { peer: { decision: "approved" } }, true)).toEqual([
      "done",
      "current",
      "upcoming",
    ]);
    expect(stageStates(["peer", "legal"], { peer: { decision: "changes_requested" } }, false)).toEqual(["returned", "upcoming"]);
    expect(stageStates(["peer"], {}, false)).toEqual(["upcoming"]);
  });
});
