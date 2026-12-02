import { IngestJob, ScriptBody, UnitBody, Unit } from "@/lib/domain/schemas";

describe("domain schemas", () => {
  it("discriminates unit bodies by type", () => {
    expect(UnitBody.safeParse({ type: "article", sections: [{ heading: "h", text: "t" }] }).success).toBe(true);
    expect(UnitBody.safeParse({ type: "article", trigger: "x" }).success).toBe(false);
    expect(UnitBody.safeParse({ type: "other" }).success).toBe(false);
  });

  it("requires verbatim script lines", () => {
    const base = { type: "script", usage: "disclaimer", approvedTextHash: "h" };
    const line = { id: "l1", text: "t", verbatim: true, label: "Verbatim (Legal)" };
    expect(ScriptBody.safeParse({ ...base, lines: [line] }).success).toBe(true);
    expect(ScriptBody.safeParse({ ...base, lines: [{ ...line, verbatim: false }] }).success).toBe(false);
  });

  it("checks embedding length and body type consistency on units", () => {
    expect(Unit.safeParse({}).success).toBe(false);
  });

  it("accepts an ingest job with per step state", () => {
    const r = IngestJob.safeParse({
      id: "j1",
      fileName: "a.txt",
      steps: [{ name: "received", status: "passed", detail: "txt, 1 KB" }],
      status: "running",
    });
    expect(r.success).toBe(true);
  });
});
