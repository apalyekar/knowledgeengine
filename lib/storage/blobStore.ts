import { toUpstreamError, UpstreamError } from "@/lib/ai/errors";

const MEM_KEY = "__answerEngineMemoryBlobs";

type Blob = { bytes: Uint8Array; contentType: string };

function memory(): Map<string, Blob> {
  const g = globalThis as unknown as Record<string, Map<string, Blob> | undefined>;
  return (g[MEM_KEY] ??= new Map());
}

/** Google Cloud Storage when a GCP project is set and STORE is not memory, in memory otherwise. */
function gcsEnabled(): boolean {
  return Boolean(process.env.GCP_PROJECT_ID) && process.env.STORE !== "memory";
}

async function bucket() {
  const name = process.env.SOURCES_BUCKET;
  if (!name) throw new UpstreamError("SOURCES_BUCKET is not set.");
  const { Storage } = await import("@google-cloud/storage");
  return new Storage({ projectId: process.env.GCP_PROJECT_ID }).bucket(name);
}

const objectName = (wsId: string, sourceId: string, version: number) => `${wsId}/${sourceId}/v${version}`;

/** Stores the original upload at `{wsId}/{sourceId}/v{n}` and returns its URI. Overwrites, so retries are safe. */
export async function putOriginal(
  wsId: string,
  sourceId: string,
  version: number,
  bytes: Uint8Array,
  contentType: string,
): Promise<string> {
  const name = objectName(wsId, sourceId, version);
  if (!gcsEnabled()) {
    const uri = `mem://${name}`;
    memory().set(uri, { bytes: new Uint8Array(bytes), contentType });
    return uri;
  }
  try {
    const b = await bucket();
    await b.file(name).save(Buffer.from(bytes), { contentType, resumable: false });
    return `gs://${b.name}/${name}`;
  } catch (e) {
    throw toUpstreamError(e);
  }
}

/**
 * Deletes every original stored for a workspace (the `{wsId}/` prefix). Best effort: a failure is logged and
 * never thrown, so idle cleanup and Reset always finish; the bucket's 30 day lifecycle rule removes anything
 * left behind. Returns whether the delete went through.
 */
export async function deleteWorkspaceOriginals(wsId: string): Promise<boolean> {
  const prefix = `${wsId}/`;
  if (!gcsEnabled()) {
    const mem = memory();
    for (const uri of [...mem.keys()]) if (uri.startsWith(`mem://${prefix}`)) mem.delete(uri);
    return true;
  }
  try {
    const b = await bucket();
    await b.deleteFiles({ prefix, force: true });
    return true;
  } catch (e) {
    console.error("Deleting uploaded files failed", wsId, e instanceof Error ? e.name : "error");
    return false;
  }
}

/** Reads back an original by the URI that putOriginal returned. Returns null when it no longer exists. */
export async function getOriginal(uri: string): Promise<Uint8Array | null> {
  if (uri.startsWith("mem://")) {
    const hit = memory().get(uri);
    return hit ? new Uint8Array(hit.bytes) : null;
  }
  const m = /^gs:\/\/([^/]+)\/(.+)$/.exec(uri);
  if (!m) return null;
  try {
    const { Storage } = await import("@google-cloud/storage");
    const file = new Storage({ projectId: process.env.GCP_PROJECT_ID }).bucket(m[1]).file(m[2]);
    const [exists] = await file.exists();
    if (!exists) return null;
    const [buf] = await file.download();
    return new Uint8Array(buf);
  } catch (e) {
    throw toUpstreamError(e);
  }
}
