import { rateLimit, resetRateLimits } from "@/lib/workspace/rateLimit";

describe("rateLimit", () => {
  beforeEach(() => resetRateLimits());

  it("allows 30 per minute then blocks with a retry hint", () => {
    const t = 1_000_000;
    for (let i = 0; i < 30; i++) expect(rateLimit("k", 30, t).ok).toBe(true);
    const r = rateLimit("k", 30, t);
    expect(r.ok).toBe(false);
    expect(r.retryAfterSec).toBeGreaterThan(0);
  });

  it("refills over time", () => {
    const t = 1_000_000;
    for (let i = 0; i < 31; i++) rateLimit("k", 30, t);
    expect(rateLimit("k", 30, t + 2_100).ok).toBe(true);
  });

  it("keeps keys independent", () => {
    for (let i = 0; i < 31; i++) rateLimit("a", 30, 5);
    expect(rateLimit("b", 30, 5).ok).toBe(true);
  });
});
