import { buildHistory, historyLabel } from "@/lib/studio/history";
import type { ActivityRow } from "@/lib/studio/data";

const ev = (id: string, action: string, at: string, version?: number): ActivityRow => ({
  id,
  action,
  actorId: "marcus",
  actorName: "Marcus Reed",
  actorRole: "reviewer",
  at,
  ...(version ? { version } : {}),
});
const versions = [
  { version: 1, createdAt: "2026-11-01T10:00:00.000Z", changeSummary: "First" },
  { version: 2, createdAt: "2026-11-20T10:00:00.000Z", changeSummary: "Second" },
  { version: 3, createdAt: "2026-11-30T10:00:00.000Z", changeSummary: "" },
];

describe("buildHistory", () => {
  it("groups events by the version their payload names, newest version first, events in time order", () => {
    const h = buildHistory(
      versions,
      [ev("b", "review_approved", "2026-11-21T09:00:00.000Z", 2), ev("a", "unit_submitted", "2026-11-20T11:00:00.000Z", 2), ev("c", "unit_edited", "2026-11-30T10:00:00.000Z", 3)],
      { version: 3, publishedVersion: 2 },
    );
    expect(h.groups.map((g) => [g.version, g.status])).toEqual([
      [3, "current"],
      [2, "published"],
      [1, "previous"],
    ]);
    expect(h.groups[1].events.map((e) => e.id)).toEqual(["a", "b"]);
    expect(h.groups[0].events.map((e) => e.id)).toEqual(["c"]);
    expect(h.other).toEqual([]);
  });

  it("places an event without a version by time, and keeps what fits nowhere in Other activity", () => {
    const h = buildHistory(
      versions,
      [ev("t", "unit_taken_offline", "2026-11-25T00:00:00.000Z"), ev("early", "ingest_started", "2026-10-01T00:00:00.000Z"), ev("ghost", "unit_edited", "2026-11-25T00:00:00.000Z", 9)],
      { version: 3, publishedVersion: 2 },
    );
    expect(h.groups.find((g) => g.version === 2)?.events.map((e) => e.id)).toEqual(["t"]);
    expect(h.other.map((e) => e.id).sort()).toEqual(["early", "ghost"]);
  });

  it("marks a version that is both current and published as Published", () => {
    expect(buildHistory(versions.slice(0, 1), [], { version: 1, publishedVersion: 1 }).groups[0].status).toBe("published");
  });
});

describe("historyLabel", () => {
  it("uses plain labels, and reads unknown actions sensibly", () => {
    expect(historyLabel("review_approved")).toBe("Approved");
    expect(historyLabel("unit_review_offline")).toBe("Stopped serving: date passed");
    expect(historyLabel("some_new_action")).toBe("Some new action");
  });
});

describe("History for units with no version documents (fix round 2)", () => {
  it("groups a fresh draft's events under its current version", () => {
    const h = buildHistory(
      [],
      [ev("s", "unit_submitted", "2026-12-01T10:00:00.000Z", 1), ev("c", "checks_run", "2026-12-01T09:00:00.000Z")],
      { version: 1, publishedVersion: null, createdAt: "2026-12-01T08:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
    );
    expect(h.groups.map((g) => [g.version, g.status])).toEqual([[1, "current"]]);
    expect(h.groups[0].events.map((e) => e.id)).toEqual(["c", "s"]);
    expect(h.other).toEqual([]);
  });

  it("gives a seeded published unit its published version, and a new draft its own group", () => {
    const h = buildHistory([], [ev("p", "unit_published", "2026-11-01T12:00:00.000Z", 1), ev("e", "unit_edited", "2026-12-01T10:00:00.000Z", 2)], {
      version: 2,
      publishedVersion: 1,
      createdAt: "2026-11-01T08:00:00.000Z",
      updatedAt: "2026-12-01T10:00:00.000Z",
      publishedAt: "2026-11-01T12:00:00.000Z",
    });
    expect(h.groups.map((g) => [g.version, g.status, g.events.map((e) => e.id)])).toEqual([
      [2, "current", ["e"]],
      [1, "published", ["p"]],
    ]);
  });
});
