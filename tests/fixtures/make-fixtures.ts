/**
 * Generates the binary and text fixtures used by the ingest tests.
 * Run with: npx tsx tests/fixtures/make-fixtures.ts
 * The outputs are committed, so this only needs to run when a fixture changes.
 *
 * locked.pdf is a real PDF encrypted with a user password (pdfkit, 128 bit), so opening it
 * without the password fails the way a customer's protected file would.
 * scanned.pdf holds only an embedded image and no text layer.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { Document, Packer, Paragraph, HeadingLevel, TextRun } from "docx";
import PDFDocument from "pdfkit";

const dir = import.meta.dirname;
const out = (name: string) => path.join(dir, name);

export const RX_LINES: { heading: string; body: string[] }[] = [
  {
    heading: "Prescription pricing",
    body: [
      "Members pay a copay set by the drug tier on their plan.",
      "Tier 1 generic drugs have a 10 dollar copay for a 30 day supply.",
      "Tier 2 preferred brand drugs have a 35 dollar copay for a 30 day supply.",
    ],
  },
  {
    heading: "Mail order",
    body: ["A 90 day supply by mail order costs two copays instead of three."],
  },
  {
    heading: "Prior authorization",
    body: ["Some drugs need approval before the plan covers them. The pharmacy tells the member when this applies."],
  },
];

function pdfToBuffer(doc: PDFKit.PDFDocument): Promise<Buffer> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.end();
  });
}

function crc32(buf: Buffer): number {
  return zlib.crc32(buf) >>> 0;
}

/** A small grey gradient PNG written by hand so no image library is needed. */
export function makePng(size = 64): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // grayscale
  const rows: Buffer[] = [];
  for (let y = 0; y < size; y++) {
    const row = Buffer.alloc(size + 1);
    for (let x = 0; x < size; x++) row[x + 1] = (x * 3 + y * 2) % 256;
    rows.push(row);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

async function textPdf(pages: string[][], options: ConstructorParameters<typeof PDFDocument>[0] = {}) {
  const doc = new PDFDocument({ ...options, info: { Title: "Fixture" } });
  pages.forEach((lines, i) => {
    if (i > 0) doc.addPage();
    doc.fontSize(12);
    for (const l of lines) doc.text(l);
  });
  return pdfToBuffer(doc);
}

async function main() {
  const flat = RX_LINES.flatMap((s) => [s.heading, ...s.body]);

  const docx = new Document({
    sections: [
      {
        children: RX_LINES.flatMap((s) => [
          new Paragraph({ text: s.heading, heading: HeadingLevel.HEADING_1 }),
          ...s.body.map((b) => new Paragraph({ children: [new TextRun(b)] })),
        ]),
      },
    ],
  });
  fs.writeFileSync(out("rx.docx"), await Packer.toBuffer(docx));

  fs.writeFileSync(out("rx.pdf"), await textPdf([flat]));

  fs.writeFileSync(
    out("six-pages.pdf"),
    await textPdf(Array.from({ length: 6 }, (_, i) => [`Page ${i + 1} of the fixture.`])),
  );

  fs.writeFileSync(out("locked.pdf"), await textPdf([flat], { userPassword: "open-sesame", ownerPassword: "owner-pw" }));

  const png = makePng();
  fs.writeFileSync(out("image.png"), png);
  const scanned = new PDFDocument();
  scanned.image(png, 50, 50, { width: 300 });
  fs.writeFileSync(out("scanned.pdf"), await pdfToBuffer(scanned));

  fs.writeFileSync(out("empty.txt"), "");

  fs.writeFileSync(
    out("notes.md"),
    [
      "# Refill notes",
      "",
      "Members can refill online, by phone or at the counter.",
      "",
      "## Timing",
      "",
      "Ask for a refill when about seven days of medicine are left.",
      "",
    ].join("\n"),
  );

  fs.writeFileSync(
    out("phi.txt"),
    [
      "# Call example",
      "",
      "Example: member Jane Doe, ID H1234567890, DOB 01/02/1960",
      "",
      "## Next step",
      "",
      "Confirm the refill date with the member.",
      "",
    ].join("\n"),
  );
}

void main();
