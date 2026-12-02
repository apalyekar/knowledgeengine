import { ROLES } from "@/lib/auth/personas";
import { canOpenPath, navForRole } from "@/lib/nav";

const hrefs = (groups: ReturnType<typeof navForRole>) => groups.flatMap((g) => g.items.map((i) => i.href));

describe("Visitors navigation", () => {
  it("appears only for the owner session, whatever the role", () => {
    for (const role of ROLES) {
      expect(hrefs(navForRole(role))).not.toContain("/platform/visitors");
      expect(hrefs(navForRole(role, { owner: false }))).not.toContain("/platform/visitors");
    }
    expect(hrefs(navForRole("admin", { owner: true })).at(-1)).toBe("/platform/visitors");
  });

  it("is left to the screen by the proxy, which answers not found to everyone else", () => {
    for (const role of ROLES) expect(canOpenPath(role, "/platform/visitors")).toBe(true);
  });
});
