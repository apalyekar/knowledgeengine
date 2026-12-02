/** Any Google Cloud failure. Routes map it to HTTP 503. Carries only a sanitised status and code. */
export class UpstreamError extends Error {
  readonly status?: number;
  readonly code?: string;

  constructor(message: string, info: { status?: number; code?: string } = {}) {
    super(message);
    this.name = "UpstreamError";
    this.status = info.status;
    this.code = info.code;
  }
}

/** Reduces a raw transport error to an UpstreamError that holds no tokens, headers or request or response bodies. */
export function toUpstreamError(e: unknown): UpstreamError {
  if (e instanceof UpstreamError) return e;
  const err = e as { status?: unknown; code?: unknown; response?: { status?: unknown } } | null;
  const rawStatus = err?.response?.status ?? err?.status;
  const status = typeof rawStatus === "number" ? rawStatus : undefined;
  const code =
    typeof err?.code === "string" || typeof err?.code === "number" ? String(err.code).slice(0, 40) : undefined;
  const parts = [status !== undefined ? `status ${status}` : null, code ? `code ${code}` : null].filter(Boolean);
  return new UpstreamError(`Upstream request failed${parts.length ? ` (${parts.join(", ")})` : ""}.`, {
    status,
    code,
  });
}

/** Safe summary of a local error such as a JSON parse failure (never a transport error). */
export function describeError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  return msg.replace(/\s+/g, " ").slice(0, 300);
}
