import { MemoryStore } from "@/lib/db/memoryStore";
import { AiCapError, chargeAi, dayKey } from "@/lib/workspace/usage";

describe("AI usage caps", () => {
  afterEach(() => {
    delete process.env.PRESENTER_WORKSPACE_IDS;
    delete process.env.AI_CALLS_PER_WORKSPACE_DAY;
    delete process.env.AI_CALLS_GLOBAL_DAY;
  });
  const now = new Date("2026-11-30T23:59:00Z");

  it("uses a UTC day key", () => {
    expect(dayKey(now)).toBe("2026-11-30");
  });

  it("allows 600 calls and rejects the 601st for a normal workspace", async () => {
    const store = new MemoryStore();
    for (let i = 0; i < 600; i++) await chargeAi("w1", 1, { store, now });
    await expect(chargeAi("w1", 1, { store, now })).rejects.toBeInstanceOf(AiCapError);
    const g = await store.get<{ calls: number }>("usage/2026-11-30");
    expect(g!.calls).toBe(600);
    const w = await store.get<{ calls: number }>("usage/2026-11-30_w1");
    expect(w!.calls).toBe(600);
  });

  it("resets on the next UTC day", async () => {
    const store = new MemoryStore();
    for (let i = 0; i < 600; i++) await chargeAi("w1", 1, { store, now });
    await chargeAi("w1", 1, { store, now: new Date("2026-12-01T00:00:01Z") });
  });

  it("charges several calls at once and refuses to overshoot", async () => {
    const store = new MemoryStore();
    process.env.AI_CALLS_PER_WORKSPACE_DAY = "10";
    await chargeAi("w1", 9, { store, now });
    await expect(chargeAi("w1", 2, { store, now })).rejects.toBeInstanceOf(AiCapError);
    await chargeAi("w1", 1, { store, now });
  });

  it("exempts presenters from the workspace cap but not the global cap", async () => {
    const store = new MemoryStore();
    process.env.PRESENTER_WORKSPACE_IDS = "pres";
    for (let i = 0; i < 601; i++) await chargeAi("pres", 1, { store, now });
    await store.set("usage/2026-11-30", { calls: 5999 });
    await chargeAi("pres", 1, { store, now });
    const err = await chargeAi("pres", 1, { store, now }).catch((e) => e);
    expect(err).toBeInstanceOf(AiCapError);
    expect(err.scope).toBe("global");
  });
});
