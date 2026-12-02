import { endpointDocs, errorSchema } from "@/lib/api/docs";

describe("API reference", () => {
  const docs = endpointDocs("https://example.test/api/v1");

  it("documents every spec 7.14 endpoint from the Zod schemas", () => {
    expect(docs.map((d) => `${d.method} ${d.path}`)).toEqual([
      "POST /answer",
      "POST /kb/{kb}/answer",
      "POST /kb/{kb}/search",
      "GET /units/{unitId}",
      "GET /traces/{traceId}",
    ]);
    const answer = docs[0];
    expect(answer.request).toMatchObject({ type: "object", required: ["question"], additionalProperties: false });
    expect(Object.keys((answer.request as { properties: object }).properties)).toEqual(["question", "channel", "language", "history", "options"]);
    const full = answer.responses[0].schema as { properties: Record<string, unknown> };
    for (const field of ["traceId", "kb", "abstained", "answer", "citations", "scripts", "task", "confidence", "stale", "risk", "handoff"]) {
      expect(full.properties).toHaveProperty(field);
    }
    const member = answer.responses[1].schema as { properties: Record<string, unknown> };
    expect(member.properties).not.toHaveProperty("confidence");
    expect(member.properties).not.toHaveProperty("stale");
    expect(errorSchema()).toMatchObject({ required: ["error", "code"] });
  });

  it("gives a curl example with the key from an environment variable, never a real key", () => {
    for (const d of docs) {
      expect(d.sample).toContain("https://example.test/api/v1");
      expect(d.sample).toContain("$ANSWER_ENGINE_KEY");
      expect(d.sample).not.toMatch(/aek_[a-f0-9]{16}_/);
    }
  });
});
