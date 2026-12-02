import { NextRequest } from "next/server";
import { createKey, hashKey, listKeys, revokeKey, verifyKey, MAX_ACTIVE_KEYS } from "@/lib/api/keys";
import { getApiKeyPepper, resetApiKeyPepperWarning } from "@/lib/api/pepper";
import { SESSION_COOKIE, signSession } from "@/lib/auth/session";
import { API_KEYS_COPY } from "@/lib/copy/api";
import { INGEST_COPY } from "@/lib/copy/ingest";
import { getMemoryStore } from "@/lib/db/memoryStore";
import { apiKeyIndexPath, ws } from "@/lib/db/paths";
import type { ApiKey, AuditEvent } from "@/lib/domain/schemas";

const current = vi.hoisted(() => ({ wsId: "", showcase: false }));
vi.mock("@/lib/workspace/current", () => ({
  getCurrentWorkspace: async () => ({ wsId: current.wsId, created: false, showcase: current.showcase }),
}));

import { GET as listRoute, POST as createRoute } from "@/app/api/internal/keys/route";
import { POST as revokeRoute } from "@/app/api/internal/keys/[id]/revoke/route";

const SECRET = "keys route secret";
const ADMIN = { personaId: "jordan", role: "admin" };
const store = getMemoryStore();
let n = 0;

function req(personaId: string, body?: unknown, path = "/api/internal/keys"): NextRequest {
  return new NextRequest(`http://localhost${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { cookie: `${SESSION_COOKIE}=${signSession(personaId, SECRET)}`, host: "localhost", "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

beforeEach(() => {
  vi.stubEnv("SESSION_SECRET", SECRET);
  vi.stubEnv("STORE", "memory");
  current.wsId = `w-keys-${++n}-${Date.now()}`;
  current.showcase = false;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("API keys", () => {
  it("shows the secret once and stores only the peppered SHA 256 hash", async () => {
    const { id, secret } = await createKey(current.wsId, ADMIN, { name: " Partner portal ", channel: "member" });
    expect(secret).toMatch(/^aek_[a-f0-9]{16}_[a-f0-9]{64}$/);
    expect(secret.startsWith(`aek_${id}_`)).toBe(true);
    const stored = (await store.get<ApiKey>(ws(current.wsId).apiKey(id)))!;
    expect(stored.keyHash).toBe(hashKey(secret, getApiKeyPepper()));
    expect(stored.keyHash).not.toBe(hashKey(secret, ""));
    expect(stored).toMatchObject({ name: "Partner portal", channel: "member", revoked: false, access: "standard" });
    expect(JSON.stringify(stored)).not.toContain(secret.slice(21));
    expect(await store.get(apiKeyIndexPath(id))).toEqual({ wsId: current.wsId });
  });

  it("verifies a key to its workspace and channel, and rejects anything else", async () => {
    const { id, secret } = await createKey(current.wsId, ADMIN, { name: "Desk", channel: "advocate", access: "admin" });
    expect(await verifyKey(`Bearer ${secret}`)).toMatchObject({ id, wsId: current.wsId, channel: "advocate", access: "admin" });
    expect(await verifyKey(`bearer ${secret}`)).not.toBeNull();
    for (const bad of [null, "", secret, `Bearer ${secret}x`, `Bearer ${secret.slice(0, -1)}0`, "Bearer aek_0000000000000000_" + "0".repeat(64)]) {
      expect(await verifyKey(bad)).toBeNull();
    }
    // A different pepper means a different hash, so the key no longer verifies.
    vi.stubEnv("API_KEY_PEPPER", "another pepper");
    expect(await verifyKey(`Bearer ${secret}`)).toBeNull();
  });

  it("gives admin access to advocate keys only", async () => {
    await expect(createKey(current.wsId, ADMIN, { name: "Portal", channel: "member", access: "admin" })).rejects.toMatchObject({ status: 400 });
    await expect(createKey(current.wsId, ADMIN, { name: "Partner", channel: "external", access: "admin" })).rejects.toMatchObject({ status: 400 });
  });

  it("validates the name and channel and caps active keys", async () => {
    await expect(createKey(current.wsId, ADMIN, { name: "  ", channel: "member" })).rejects.toMatchObject({ status: 400, message: API_KEYS_COPY.nameRequired });
    await expect(createKey(current.wsId, ADMIN, { name: "x".repeat(61), channel: "member" })).rejects.toMatchObject({ status: 400 });
    await expect(createKey(current.wsId, ADMIN, { name: "Bad", channel: "admin" })).rejects.toMatchObject({ status: 400 });
    for (let i = 0; i < MAX_ACTIVE_KEYS; i++) await createKey(current.wsId, ADMIN, { name: `K${i}`, channel: "member" });
    await expect(createKey(current.wsId, ADMIN, { name: "One more", channel: "member" })).rejects.toMatchObject({ status: 400 });
  });

  it("revokes a key so it stops verifying, and audits create and revoke without the secret", async () => {
    const { id, secret } = await createKey(current.wsId, ADMIN, { name: "Desk", channel: "advocate" });
    const revoked = await revokeKey(current.wsId, ADMIN, id);
    expect(revoked).toMatchObject({ id, revoked: true });
    expect(await verifyKey(`Bearer ${secret}`)).toBeNull();
    await revokeKey(current.wsId, ADMIN, id);
    const events = await store.list<AuditEvent>(ws(current.wsId).audit());
    expect(events.filter((e) => e.action === "api_key_created")).toHaveLength(1);
    expect(events.filter((e) => e.action === "api_key_revoked")).toHaveLength(1);
    expect(JSON.stringify(events)).not.toContain(secret);
    const stored = (await store.get<ApiKey>(ws(current.wsId).apiKey(id)))!;
    expect(JSON.stringify(events)).not.toContain(stored.keyHash);
    await expect(revokeKey(current.wsId, ADMIN, "0123456789abcdef")).rejects.toMatchObject({ status: 404 });
    await expect(revokeKey(current.wsId, ADMIN, "../x")).rejects.toMatchObject({ status: 404 });
  });

  it("lists keys newest first without hashes", async () => {
    await createKey(current.wsId, ADMIN, { name: "First", channel: "advocate" });
    await new Promise((r) => setTimeout(r, 5));
    await createKey(current.wsId, ADMIN, { name: "Second", channel: "member" });
    const keys = await listKeys(current.wsId);
    expect(keys.map((k) => k.name)).toEqual(["Second", "First"]);
    expect(JSON.stringify(keys)).not.toMatch(/keyHash|secret/);
    expect(keys[0].prefix).toMatch(/^aek_[a-f0-9]{16}$/);
  });
});

describe("API key pepper", () => {
  it("falls back to a labelled development pepper with a warning, and refuses to in production", () => {
    vi.stubEnv("API_KEY_PEPPER", "");
    resetApiKeyPepperWarning();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(getApiKeyPepper()).toMatch(/development/);
    getApiKeyPepper();
    expect(warn).toHaveBeenCalledTimes(1);
    vi.stubEnv("NODE_ENV", "production");
    expect(() => getApiKeyPepper()).toThrow(/API_KEY_PEPPER/);
    vi.stubEnv("API_KEY_PEPPER", "from secret manager");
    expect(getApiKeyPepper()).toBe("from secret manager");
  });
});

describe("key manager routes", () => {
  it("lets the Admin create, list and revoke keys", async () => {
    const created = await createRoute(req("jordan", { name: "Portal", channel: "member" }));
    expect(created.status).toBe(201);
    const { id, secret, key } = await created.json();
    expect(secret).toMatch(/^aek_/);
    expect(key).toMatchObject({ id, name: "Portal", channel: "member", revoked: false });
    const listed = await (await listRoute(req("jordan"))).json();
    expect(listed.keys).toHaveLength(1);
    expect(JSON.stringify(listed)).not.toContain(secret);
    const revoked = await revokeRoute(req("jordan", {}, `/api/internal/keys/${id}/revoke`), { params: Promise.resolve({ id }) });
    expect(revoked.status).toBe(200);
    expect((await revoked.json()).key.revoked).toBe(true);
  });

  it("refuses every other role with an audited 403", async () => {
    for (const persona of ["sam", "alex", "priya", "dana"]) {
      expect((await createRoute(req(persona, { name: "Portal", channel: "member" }))).status).toBe(403);
      expect((await listRoute(req(persona))).status).toBe(403);
    }
    const { id } = await createKey(current.wsId, ADMIN, { name: "Desk", channel: "advocate" });
    expect((await revokeRoute(req("sam", {}, `/api/internal/keys/${id}/revoke`), { params: Promise.resolve({ id }) })).status).toBe(403);
    const events = await store.list<AuditEvent>(ws(current.wsId).audit());
    expect(events.some((e) => e.action === "denied" && e.actorId === "sam")).toBe(true);
  });

  it("turns create and revoke off in the shared demo", async () => {
    current.showcase = true;
    const res = await createRoute(req("jordan", { name: "Portal", channel: "member" }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: INGEST_COPY.showcase });
    expect(INGEST_COPY.showcase).toBe("Editing is turned off in the shared demo.");
    const revoke = await revokeRoute(req("jordan", {}, "/api/internal/keys/0123456789abcdef/revoke"), {
      params: Promise.resolve({ id: "0123456789abcdef" }),
    });
    expect(revoke.status).toBe(403);
    expect(await revoke.json()).toEqual({ error: INGEST_COPY.showcase });
  });

  it("never audits a list denial into the shared showcase", async () => {
    current.showcase = true;
    current.wsId = "showcase";
    const before = (await store.list<AuditEvent>(ws("showcase").audit())).length;
    expect((await listRoute(req("sam"))).status).toBe(403);
    expect(await store.list<AuditEvent>(ws("showcase").audit())).toHaveLength(before);
  });
});
