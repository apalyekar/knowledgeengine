import { STUDIO_COMMON } from "@/lib/copy/studio";

/** Sends a JSON POST to an internal route and returns the error message, or null on success. */
export async function postJson(url: string, body?: unknown): Promise<string | null> {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body ?? {}),
    });
    if (res.ok) return null;
    const data = (await res.json().catch(() => null)) as { error?: unknown } | null;
    return typeof data?.error === "string" ? data.error : STUDIO_COMMON.requestFailed;
  } catch {
    return STUDIO_COMMON.requestFailed;
  }
}
