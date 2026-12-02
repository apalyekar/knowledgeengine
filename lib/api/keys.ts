import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { HttpError } from "@/lib/auth/guard";
import { API_KEYS_COPY } from "@/lib/copy/api";
import { apiKeyIndexPath, ws } from "@/lib/db/paths";
import { getStore, type Store } from "@/lib/db/store";
import { ApiKey } from "@/lib/domain/schemas";
import { AUDIT_ACTIONS, audit } from "@/lib/governance/audit";
import { DEFAULT_CHANNELS, type ChannelConfig } from "@/lib/prompts/channel";
import { getApiKeyPepper } from "./pepper";

export type ApiChannel = ChannelConfig["channel"];
export type ApiKeyAccess = "standard" | "admin";

/** A verified key: the stored record with its id and the workspace it is bound to. Never carries the secret. */
export type VerifiedKey = {
  id: string;
  wsId: string;
  name: string;
  channel: ApiChannel;
  access: ApiKeyAccess;
  channelConfig: ChannelConfig;
};

/** What the key manager shows: never the hash or the secret. */
export type ApiKeySummary = {
  id: string;
  name: string;
  prefix: string;
  channel: ApiChannel;
  access: ApiKeyAccess;
  createdAt: string;
  revoked: boolean;
  revokedAt: string | null;
};

type IndexDoc = { wsId: string };
type Actor = { personaId: string; role: string };

/** Recognisable prefix, so a leaked key is easy to find in code and logs. */
export const KEY_PREFIX = "aek_";
/** `aek_`, a 16 hex character key id, `_`, and 64 hex characters (256 random bits). */
const TOKEN = /^aek_([a-f0-9]{16})_([a-f0-9]{64})$/;
export const KEY_ID_PATTERN = /^[a-f0-9]{16}$/;
export const MAX_ACTIVE_KEYS = 10;
export const MAX_KEY_NAME = 60;

/** SHA 256 of the full key and the pepper, as hex. The key itself is never stored. */
export function hashKey(secret: string, pepper: string = getApiKeyPepper()): string {
  return createHash("sha256").update(secret + pepper, "utf8").digest("hex");
}

const prefixOf = (id: string) => `${KEY_PREFIX}${id}`;

function equalHex(a: string, b: string): boolean {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

/** Validates a new key's name and returns it trimmed. Throws a 400 HttpError with plain copy. */
function checkName(name: unknown): string {
  const trimmed = typeof name === "string" ? name.trim() : "";
  if (!trimmed) throw new HttpError(400, API_KEYS_COPY.nameRequired);
  if (trimmed.length > MAX_KEY_NAME) throw new HttpError(400, API_KEYS_COPY.nameTooLong);
  return trimmed;
}

/**
 * Creates a key bound to the workspace and one channel config. Returns the secret once; only its peppered
 * SHA 256 hash is stored. Admin access (reading traces) is limited to advocate keys, so member and external
 * keys can never read internal steps. Audited without the secret or the hash.
 */
export async function createKey(
  wsId: string,
  actor: Actor,
  input: { name: unknown; channel: unknown; access?: unknown },
  store: Store = getStore(),
): Promise<{ id: string; secret: string; key: ApiKeySummary }> {
  const name = checkName(input.name);
  if (input.channel !== "advocate" && input.channel !== "member" && input.channel !== "external") {
    throw new HttpError(400, API_KEYS_COPY.channelHelp);
  }
  const channel: ApiChannel = input.channel;
  if (input.access === "admin" && channel !== "advocate") throw new HttpError(400, API_KEYS_COPY.adminHelp);
  const access: ApiKeyAccess = input.access === "admin" ? "admin" : "standard";

  const active = (await store.list<ApiKey>(ws(wsId).apiKeys())).filter((k) => !k.revoked).length;
  if (active >= MAX_ACTIVE_KEYS) throw new HttpError(400, API_KEYS_COPY.tooMany(MAX_ACTIVE_KEYS));

  const id = randomBytes(8).toString("hex");
  const secret = `${KEY_PREFIX}${id}_${randomBytes(32).toString("hex")}`;
  const createdAt = new Date().toISOString();
  const record: ApiKey = {
    name,
    channel,
    keyHash: hashKey(secret),
    channelConfig: { ...DEFAULT_CHANNELS[channel] },
    createdAt,
    revoked: false,
    access,
    createdBy: actor.personaId,
  };
  // The record first, then the index: an index entry always points at a stored record.
  await store.set(ws(wsId).apiKey(id), record);
  await store.set<IndexDoc>(apiKeyIndexPath(id), { wsId });
  await audit(wsId, {
    actorId: actor.personaId,
    actorRole: actor.role,
    action: AUDIT_ACTIONS.api_key_created,
    targetType: "apiKey",
    targetId: id,
    before: null,
    after: { name, channel, access },
  });
  return { id, secret, key: summarize(id, record) };
}

/**
 * Resolves `Authorization: Bearer <key>` to its key, or null for a missing, malformed, unknown or revoked key.
 * The workspace comes from the key's own record, never from the request. Hashes are compared in constant time.
 */
export async function verifyKey(header: string | null, store: Store = getStore()): Promise<VerifiedKey | null> {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header ?? "");
  const token = match?.[1] ?? "";
  const parts = TOKEN.exec(token);
  if (!parts) return null;
  const id = parts[1];
  const index = await store.get<IndexDoc>(apiKeyIndexPath(id));
  if (!index || typeof index.wsId !== "string") return null;
  const parsed = ApiKey.safeParse(await store.get<unknown>(ws(index.wsId).apiKey(id)));
  if (!parsed.success) return null;
  const record = parsed.data;
  if (!equalHex(hashKey(token), record.keyHash) || record.revoked) return null;
  return {
    id,
    wsId: index.wsId,
    name: record.name,
    channel: record.channel,
    access: record.access === "admin" && record.channel === "advocate" ? "admin" : "standard",
    channelConfig: { ...DEFAULT_CHANNELS[record.channel] },
  };
}

/** Revokes a key in the workspace. Calls with it return 401 at once. Revoking twice is a no op. Audited. */
export async function revokeKey(wsId: string, actor: Actor, id: string, store: Store = getStore()): Promise<ApiKeySummary> {
  if (!KEY_ID_PATTERN.test(id)) throw new HttpError(404, API_KEYS_COPY.notFound);
  const path = ws(wsId).apiKey(id);
  const parsed = ApiKey.safeParse(await store.get<unknown>(path));
  if (!parsed.success) throw new HttpError(404, API_KEYS_COPY.notFound);
  if (parsed.data.revoked) return summarize(id, parsed.data);
  const revokedAt = new Date().toISOString();
  await store.update(path, { revoked: true, revokedAt });
  await audit(wsId, {
    actorId: actor.personaId,
    actorRole: actor.role,
    action: AUDIT_ACTIONS.api_key_revoked,
    targetType: "apiKey",
    targetId: id,
    before: { revoked: false },
    after: { revoked: true },
  });
  return summarize(id, { ...parsed.data, revoked: true, revokedAt });
}

/** The workspace's keys, newest first, without hashes. */
export async function listKeys(wsId: string, store: Store = getStore()): Promise<ApiKeySummary[]> {
  const docs = await store.list<unknown>(ws(wsId).apiKeys());
  const out: ApiKeySummary[] = [];
  for (const doc of docs) {
    const parsed = ApiKey.safeParse(doc);
    if (parsed.success) out.push(summarize(doc.id, parsed.data));
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function summarize(id: string, k: ApiKey): ApiKeySummary {
  return {
    id,
    name: k.name,
    prefix: prefixOf(id),
    channel: k.channel,
    access: k.access === "admin" && k.channel === "advocate" ? "admin" : "standard",
    createdAt: k.createdAt,
    revoked: k.revoked,
    revokedAt: k.revokedAt ?? null,
  };
}
