import { cn } from "@/lib/utils";

test("keeps a type scale size next to a text color", () => {
  for (const size of ["overline", "caption", "dense", "body", "lead", "section", "page", "display"]) {
    expect(cn(`text-${size}`, "text-ink-muted")).toBe(`text-${size} text-ink-muted`);
  }
});

test("still resolves real conflicts", () => {
  expect(cn("text-body", "text-caption")).toBe("text-caption");
  expect(cn("text-ink", "text-brand-700")).toBe("text-brand-700");
  expect(cn("px-2", false, "px-4")).toBe("px-4");
});
