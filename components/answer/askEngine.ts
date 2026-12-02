import { CHANNEL_COPY } from "@/lib/copy/channels";

/** Live answers take about 10 to 40 seconds; past this the browser stops waiting and offers a retry. */
const TIMEOUT_MS = 90_000;

export type AskOutcome<T> = { ok: true; data: T } | { ok: false; message: string };

/**
 * Posts a question to the internal answer route. A daily cap (429) or upstream failure (503) still carries a
 * full response with calm copy, which is returned as data; any other failure returns a message to show.
 */
export async function askEngine<T extends object>(body: Record<string, unknown>, isResponse: (v: unknown) => v is T): Promise<AskOutcome<T>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch("/api/internal/answer", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const data: unknown = await res.json().catch(() => null);
    if (isResponse(data)) return { ok: true, data };
    const error = data && typeof data === "object" && "error" in data && typeof data.error === "string" ? data.error : null;
    return { ok: false, message: error ?? CHANNEL_COPY.network };
  } catch (e) {
    return { ok: false, message: e instanceof DOMException && e.name === "AbortError" ? CHANNEL_COPY.timeout : CHANNEL_COPY.network };
  } finally {
    clearTimeout(timer);
  }
}
