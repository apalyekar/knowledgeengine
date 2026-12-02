import type { Unit } from "@/lib/domain/schemas";
import { stageApprovers, waitingFor, waitingLine, waitingSummary } from "@/lib/studio/waiting";

const unit = (over: Partial<Unit>) => ({ status: "draft", version: 2, published: { version: 1 }, ownerId: "priya", ...over }) as Pick<Unit, "status" | "version" | "published" | "ownerId">;

describe("who a drafted update is waiting for", () => {
  it("names the author for a draft, returned changes, or a stale piece with no new version", () => {
    expect(waitingLine(waitingFor(unit({ status: "draft" }), null))).toBe("Waiting for author (Priya Shah)");
    expect(waitingLine(waitingFor(unit({ status: "changes_requested" }), null))).toBe("Waiting for author (Priya Shah)");
    expect(waitingLine(waitingFor(unit({ status: "approved", version: 1 }), null))).toBe("Waiting for author (Priya Shah)");
    expect(waitingLine(waitingFor(unit({ status: "draft", ownerId: "someone" }), null))).toBe("Waiting for author");
  });

  it("names the approver of the current review stage, the same people the Approvals queue shows", () => {
    expect(stageApprovers("peer")).toEqual(["Marcus Reed"]);
    expect(waitingLine(waitingFor(unit({ status: "in_review" }), "peer"))).toBe("Waiting for peer reviewer (Marcus Reed)");
    expect(waitingLine(waitingFor(unit({ status: "in_review" }), "legal"))).toBe("Waiting for Legal approver (Dana Ortiz)");
    expect(waitingLine(waitingFor(unit({ status: "in_review" }), "clinical"))).toBe("Waiting for Clinical approver (Dr. Lena Park)");
  });

  it("says Ready to publish once every approval is in", () => {
    expect(waitingLine(waitingFor(unit({ status: "approved", version: 2 }), null))).toBe("Ready to publish");
  });

  it("names the role only when more than two people could act", () => {
    expect(waitingLine({ kind: "peer", names: ["A", "B", "C"] })).toBe("Waiting for peer reviewer");
    expect(waitingLine({ kind: "peer", names: ["A", "B"] })).toBe("Waiting for peer reviewer (A, B)");
  });

  it("summarises a change by role, or Done", () => {
    expect(waitingSummary([])).toBe("Done");
    expect(
      waitingSummary([
        { kind: "author", names: [] },
        { kind: "legal", names: [] },
        { kind: "author", names: [] },
        { kind: "publish", names: [] },
      ]),
    ).toBe("2 with author, 1 with Legal approver, 1 ready to publish");
  });
});
