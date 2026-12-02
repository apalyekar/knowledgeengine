import { NextRequest } from "next/server";
import { proxy } from "@/proxy";
import { signSession } from "@/lib/auth/session";
import { getSessionSecret } from "@/lib/auth/secret";
import { MemoryStore } from "@/lib/db/memoryStore";
import { ensureWorkspace } from "@/lib/workspace/workspace";

const GOOD = "abcdef0123456789abcdef01";

function req(headers: Record<string, string>) {
  const token = signSession("dana", getSessionSecret());
  const cookie = [`ae_session=${token}`, headers.cookie].filter(Boolean).join("; ");
  return new NextRequest("http://localhost/api/internal/ping", { headers: { ...headers, cookie } });
}

/** Next encodes overridden request headers as x-middleware-request-* on the response. */
const forwarded = (res: Response, name: string) => res.headers.get(`x-middleware-request-${name}`);

describe("proxy workspace resolution", () => {
  it("replaces a spoofed x-ae-ws when a valid cookie exists", () => {
    const res = proxy(req({ cookie: `ae_ws=${GOOD}`, "x-ae-ws": "evilevilevilevilevil" }));
    expect(forwarded(res, "x-ae-ws")).toBe(GOOD);
    expect(res.cookies.get("ae_ws")).toBeUndefined();
  });

  it("issues one new id for a malformed cookie, used for header and Set-Cookie alike", async () => {
    const res = proxy(req({ cookie: "ae_ws=../../bad", "x-ae-ws": "evil" }));
    const setId = res.cookies.get("ae_ws")?.value;
    expect(setId).toMatch(/^[a-z0-9]{16,64}$/);
    expect(forwarded(res, "x-ae-ws")).toBe(setId);
    const store = new MemoryStore();
    await ensureWorkspace(forwarded(res, "x-ae-ws")!, store);
    const all = await store.list("workspaces");
    expect(all.map((w) => w.id)).toEqual([setId]);
  });

  it("sets a hardened cookie when missing", () => {
    const res = proxy(req({}));
    const c = res.cookies.get("ae_ws");
    expect(c?.httpOnly).toBe(true);
    expect(c?.secure).toBe(true);
    expect(c?.sameSite).toBe("lax");
    expect(c?.maxAge).toBe(604800);
  });
});


describe("proxy on the public API", () => {
  const v1 = (headers: Record<string, string>) => new NextRequest("http://localhost/api/v1/answer", { method: "POST", headers });

  it("drops a client sent x-ae-ws when there is no workspace cookie, and never answers 401 or mints a workspace", () => {
    const res = proxy(v1({ "x-ae-ws": GOOD, authorization: "Bearer aek_x" }));
    expect(res.status).toBe(200);
    expect(forwarded(res, "x-ae-ws")).toBeNull();
    expect(res.headers.get("x-middleware-override-headers") ?? "").not.toContain("x-ae-ws");
    expect(res.cookies.get("ae_ws")).toBeUndefined();
  });

  it("replaces a spoofed x-ae-ws with the valid workspace cookie for session calls", () => {
    const res = proxy(v1({ cookie: `ae_ws=${GOOD}`, "x-ae-ws": "evilevilevilevilevil" }));
    expect(forwarded(res, "x-ae-ws")).toBe(GOOD);
    expect(res.cookies.get("ae_ws")).toBeUndefined();
  });

  it("covers /api/v1 in the matcher", async () => {
    const { config } = await import("@/proxy");
    expect(config.matcher).toContain("/api/v1/:path*");
  });
});
