import { ACTIONS, can, type Action } from "@/lib/auth/permissions";
import { PERSONAS, ROLES, type Role } from "@/lib/auth/personas";

// Mirrors spec section 6.1 row by row. Order: author, reviewer, legal, clinical, advocate, member, admin.
const MATRIX: Record<Action, string> = {
  ingest: "x.....x",
  editDraft: "x......",
  submit: "x......",
  acceptSuggestion: "xx.....",
  approvePeer: ".x.....",
  approveLegal: "..x....",
  approveClinical: "...x...",
  publish: ".xxx...",
  retireSource: "..x...x",
  resolveConflict: "..xx...",
  simulateDrift: "x.....x",
  askAdvocate: "....x.x",
  askMember: ".....xx",
  viewPlatform: "......x",
  runEvals: "......x",
  manageKeys: "......x",
  resetWorkspace: "......x",
  proposeRiskPolicy: "......x",
  approveRiskPolicy: "..x....",
  viewGaps: "xx....x",
  draftGap: "xx....x",
  viewHandoffs: "..xx..x",
  // Spec 7.18: the thresholds editor is an Admin screen.
  editThresholds: "......x",
  // Workspace settings (review dates, answer display) are Admin only.
  editSettings: "......x",
  viewLibrary: "xxxxx.x",
};
const ORDER: Role[] = ["author", "reviewer", "legal", "clinical", "advocate", "member", "admin"];

describe("can", () => {
  it("covers every action in the matrix", () => {
    expect([...ACTIONS].sort()).toEqual(Object.keys(MATRIX).sort());
    expect([...ROLES].sort()).toEqual([...ORDER].sort());
  });

  for (const [action, row] of Object.entries(MATRIX) as [Action, string][]) {
    ORDER.forEach((role, i) => {
      const expected = row[i] === "x";
      it(`${role} ${expected ? "can" : "cannot"} ${action}`, () => {
        expect(can(role, action)).toBe(expected);
      });
    });
  }

  it("matches the called out examples", () => {
    expect(can("reviewer", "approveLegal")).toBe(false);
    expect(can("legal", "approveLegal")).toBe(true);
    expect(can("admin", "proposeRiskPolicy")).toBe(true);
    expect(can("admin", "approveRiskPolicy")).toBe(false);
    expect(can("member", "viewLibrary")).toBe(false);
  });

  it("denies unknown roles and actions", () => {
    expect(can("intruder" as Role, "viewLibrary")).toBe(false);
    expect(can("admin", "deleteEverything" as Action)).toBe(false);
  });
});

describe("PERSONAS", () => {
  it("lists the seven personas from spec 6 with their homes", () => {
    expect(PERSONAS.map((p) => [p.username, p.role, p.home])).toEqual([
      ["priya.author", "author", "/studio/sources"],
      ["marcus.reviewer", "reviewer", "/studio/review"],
      ["dana.legal", "legal", "/studio/review"],
      ["lena.clinical", "clinical", "/studio/review"],
      ["sam.advocate", "advocate", "/advocate"],
      ["alex.member", "member", "/chat"],
      ["jordan.admin", "admin", "/platform/overview"],
    ]);
    expect(new Set(PERSONAS.map((p) => p.id)).size).toBe(7);
  });
});
