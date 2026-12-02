import fs from "node:fs";
import path from "node:path";
import { extractText, IngestStop } from "@/lib/pipeline/textExtract";
import { INGEST_COPY } from "@/lib/copy/ingest";

const fx = (name: string) => ({ name, bytes: new Uint8Array(fs.readFileSync(path.join("tests/fixtures", name))) });

async function stopOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(IngestStop);
    return (e as Error).message;
  }
  throw new Error("expected IngestStop");
}

describe("extractText", () => {
  it("reads a docx", async () => {
    const r = await extractText(fx("rx.docx"));
    expect(r.text).toContain("Prescription pricing");
    expect(r.text).toContain("Tier 1 generic drugs");
    expect(r.pages).toBe(1);
  });

  it("reads a text pdf and counts pages", async () => {
    const r = await extractText(fx("rx.pdf"));
    expect(r.text).toContain("Mail order");
    expect(r.pages).toBe(1);
  });

  it("reads markdown as UTF-8", async () => {
    const r = await extractText(fx("notes.md"));
    expect(r.text).toContain("# Refill notes");
  });

  it("stops on a scanned pdf", async () => {
    expect(await stopOf(extractText(fx("scanned.pdf")))).toBe("This PDF looks scanned. Upload a text based version.");
  });

  it("stops on an empty file", async () => {
    expect(await stopOf(extractText(fx("empty.txt")))).toBe(INGEST_COPY.empty);
  });

  it("stops on a locked pdf", async () => {
    expect(await stopOf(extractText(fx("locked.pdf")))).toBe("This file couldn't be opened.");
  });

  it("stops on a corrupt docx", async () => {
    const bytes = new TextEncoder().encode("not a zip file");
    expect(await stopOf(extractText({ name: "bad.docx", bytes }))).toBe("This file couldn't be opened.");
  });

  it("stops on an unsupported type", async () => {
    expect(await stopOf(extractText(fx("image.png")))).toBe(INGEST_COPY.unsupported);
  });

  it("stops on a pdf over the page limit", async () => {
    expect(await stopOf(extractText(fx("six-pages.pdf")))).toBe(INGEST_COPY.overPages);
  });

  it("stops on a file over 5 MB", async () => {
    const bytes = new Uint8Array(5 * 1024 * 1024 + 1).fill(97);
    expect(await stopOf(extractText({ name: "big.txt", bytes }))).toBe(INGEST_COPY.overSize);
  });

  it("estimates pages from words and enforces the word limit", async () => {
    const words = (n: number) => new TextEncoder().encode(Array.from({ length: n }, () => "word").join(" "));
    const ok = await extractText({ name: "a.txt", bytes: words(1200) });
    expect(ok.pages).toBe(3);
    expect(await stopOf(extractText({ name: "b.txt", bytes: words(15_001) }))).toBe(INGEST_COPY.overWords);
  });
});
