import { MAX_PAGE, PAGE_SIZE, pageHref, pageNumbers, pageParam, pageWindow, paginate } from "@/lib/paging";

describe("paging helper", () => {
  it("reads a 1 based page from the address, anything else is page 1", () => {
    expect(pageParam("3")).toBe(3);
    expect(pageParam(["4", "5"])).toBe(4);
    for (const bad of [undefined, "", "0", "-2", "x", "NaN", "Infinity", "2abc", "1e3", "2.5", "0x10", " "]) expect(pageParam(bad)).toBe(1);
    expect(pageParam(" 7 ")).toBe(7);
  });

  it("caps a huge page number, so no address can ask for an offset past what a store accepts", () => {
    expect(pageParam("90000000")).toBe(MAX_PAGE);
    expect(pageParam("999999999999")).toBe(MAX_PAGE);
    expect(pageParam("9".repeat(40))).toBe(1);
    expect(pageWindow(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, 25).page).toBe(MAX_PAGE);
    expect(pageWindow(Infinity, 60, 25).page).toBe(1);
  });

  it("finds the page window and keeps a page past the end on the last page", () => {
    expect(pageWindow(1, 0)).toEqual({ page: 1, pages: 1, offset: 0 });
    expect(pageWindow(2, 60, 25)).toEqual({ page: 2, pages: 3, offset: 25 });
    expect(pageWindow(9, 60, 25)).toEqual({ page: 3, pages: 3, offset: 50 });
    expect(pageWindow(0, 60, 25)).toEqual({ page: 1, pages: 3, offset: 0 });
    expect(pageWindow(2.7, 60, 25).page).toBe(2);
  });

  it("pages at exact boundaries, 25 rows by default", () => {
    const items = Array.from({ length: 50 }, (_, i) => i);
    expect(PAGE_SIZE).toBe(25);
    expect(paginate(items, 1)).toEqual({ items: items.slice(0, 25), page: 1, pages: 2, total: 50, size: 25 });
    expect(paginate(items, 2).items).toEqual(items.slice(25, 50));
    expect(paginate(items, 3).page).toBe(2);
    expect(paginate([...items, 50], 3)).toMatchObject({ items: [50], page: 3, pages: 3, total: 51 });
    expect(paginate([], 4)).toEqual({ items: [], page: 1, pages: 1, total: 0, size: 25 });
    expect(paginate(items, 2, 20)).toMatchObject({ items: items.slice(20, 40), pages: 3, size: 20 });
  });

  it("builds page addresses that keep every filter and drop page 1", () => {
    expect(pageHref("/studio/library", { q: "rx card", kb: "pharmacy", page: "3" }, 2)).toBe("/studio/library?q=rx+card&kb=pharmacy&page=2");
    expect(pageHref("/studio/library", { q: "rx", page: "3" }, 1)).toBe("/studio/library?q=rx");
    expect(pageHref("/platform/traces", {}, 1)).toBe("/platform/traces");
    expect(pageHref("/x", { tag: ["a", "b"], skip: undefined }, 2)).toBe("/x?tag=a&tag=b&page=2");
    // A second list on the same screen has its own parameter and keeps the first list's page.
    expect(pageHref("/studio/review", { page: "2" }, 3, "readyPage")).toBe("/studio/review?page=2&readyPage=3");
  });

  it("shows the first, last and nearby page numbers with gaps", () => {
    expect(pageNumbers(1, 1)).toEqual([1]);
    expect(pageNumbers(3, 7)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(pageNumbers(1, 20)).toEqual([1, 2, 3, 4, "gap", 20]);
    expect(pageNumbers(10, 20)).toEqual([1, "gap", 9, 10, 11, "gap", 20]);
    expect(pageNumbers(20, 20)).toEqual([1, "gap", 17, 18, 19, 20]);
    // A gap of one page shows that page instead.
    expect(pageNumbers(4, 9)).toEqual([1, 2, 3, 4, 5, "gap", 9]);
  });
});
