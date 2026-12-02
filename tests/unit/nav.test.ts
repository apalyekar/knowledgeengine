import { NAV_GROUPS, activeNavHref, canOpenPath, navForRole } from "@/lib/nav";

const keys = (role: Parameters<typeof navForRole>[0]) => navForRole(role).flatMap((g) => g.items.map((i) => i.key));

test("advocate sees only Advocate, Knowledge library and Knowledge Graph", () => {
  expect(keys("advocate").sort()).toEqual(["advocate", "graph", "library"]);
});

test("Knowledge Graph sits directly below Knowledge library, for the same roles", () => {
  const studio = NAV_GROUPS.find((g) => g.key === "studio")!.items;
  const at = studio.findIndex((i) => i.key === "library");
  expect(studio[at + 1]).toMatchObject({ key: "graph", href: "/studio/graph", actions: studio[at].actions });
  expect(canOpenPath("advocate", "/studio/graph")).toBe(true);
  expect(canOpenPath("member", "/studio/graph")).toBe(false);
});

test("member sees only member chat", () => {
  expect(keys("member")).toEqual(["chat"]);
});

test("each persona home is in its own navigation, except the member chat layout", () => {
  expect(keys("author")).toContain("sources");
  for (const role of ["reviewer", "legal", "clinical"] as const) expect(keys(role)).toContain("review");
  expect(keys("admin")).toContain("overview");
});

test("platform screens stay admin only, apart from approvals and handoffs", () => {
  expect(navForRole("reviewer").map((g) => g.key)).toEqual(["studio"]);
  expect(keys("legal")).toEqual(expect.arrayContaining(["riskPolicy", "handoffs"]));
  expect(keys("legal")).not.toContain("audit");
  expect(keys("admin")).toEqual(expect.arrayContaining(["traces", "api", "audit", "settings", "chat", "advocate"]));
});

test("evals have no navigation item (owner ruling R9)", () => {
  expect(keys("admin")).not.toContain("evals");
  expect(NAV_GROUPS.flatMap((g) => g.items).some((i) => i.href === "/platform/evals")).toBe(false);
});

test("active item matches the longest prefix", () => {
  const groups = navForRole("admin");
  expect(activeNavHref("/studio/sources/abc", groups)).toBe("/studio/sources");
  expect(activeNavHref("/platform/overview", groups)).toBe("/platform/overview");
  expect(activeNavHref("/studio/sourcesx", groups)).toBeUndefined();
});

test("screen access follows the navigation rules, including sub paths", () => {
  expect(canOpenPath("advocate", "/advocate")).toBe(true);
  expect(canOpenPath("advocate", "/studio/library?q=x".split("?")[0])).toBe(true);
  expect(canOpenPath("advocate", "/studio/sources/abc")).toBe(false);
  expect(canOpenPath("member", "/studio/review")).toBe(false);
  expect(canOpenPath("legal", "/platform/risk-policy")).toBe(true);
  expect(canOpenPath("legal", "/platform/audit")).toBe(false);
  expect(canOpenPath("admin", "/chat")).toBe(true);
  // Paths outside the navigation are left to the page itself.
  expect(canOpenPath("member", "/studio/units/123/history")).toBe(false);
  expect(canOpenPath("member", "/somewhere-else")).toBe(true);
});
