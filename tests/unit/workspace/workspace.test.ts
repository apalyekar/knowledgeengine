import { MemoryStore } from "@/lib/db/memoryStore";
import { ensureWorkspace, isPresenter, MAX_WORKSPACES, SHOWCASE_ID } from "@/lib/workspace/workspace";

describe("workspaces", () => {
  it("creates one when there is no cookie", async () => {
    const store = new MemoryStore();
    const r = await ensureWorkspace(undefined, store);
    expect(r.created).toBe(true);
    expect(r.showcase).toBe(false);
    expect(r.wsId).toMatch(/^[a-z0-9]{16,}$/);
    expect(await store.get(`workspaces/${r.wsId}`)).not.toBeNull();
  });

  it("keeps a valid cookie's workspace", async () => {
    const store = new MemoryStore();
    const a = await ensureWorkspace(undefined, store);
    const b = await ensureWorkspace(a.wsId, store);
    expect(b).toEqual({ wsId: a.wsId, created: false, showcase: false });
  });

  it("never trusts a malformed cookie id", async () => {
    const store = new MemoryStore();
    const odd = await ensureWorkspace("../../x", store);
    expect(odd.wsId).not.toBe("../../x");
    expect(odd.created).toBe(true);
  });

  it("sends the 201st visitor to the showcase", async () => {
    const store = new MemoryStore();
    for (let i = 0; i < MAX_WORKSPACES; i++) {
      const r = await ensureWorkspace(undefined, store);
      expect(r.showcase).toBe(false);
    }
    const over = await ensureWorkspace(undefined, store);
    expect(over).toEqual({ wsId: SHOWCASE_ID, created: false, showcase: true });
    const again = await ensureWorkspace(SHOWCASE_ID, store);
    expect(again.showcase).toBe(true);
  });

  it("recognises presenter workspaces from the environment", () => {
    process.env.PRESENTER_WORKSPACE_IDS = "abc, def";
    expect(isPresenter("def")).toBe(true);
    expect(isPresenter("zzz")).toBe(false);
    delete process.env.PRESENTER_WORKSPACE_IDS;
    expect(isPresenter("abc")).toBe(false);
  });
});
