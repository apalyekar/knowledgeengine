/**
 * Runs once when a server instance starts. Starts the Cloud Trace exporter and fails fast in production when
 * SESSION_SECRET, API_KEY_PEPPER or DEMO_PASSWORD is missing, instead of at the first sign in or API call. Skipped while `next build` prerenders pages.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  const { getSessionSecret } = await import("./lib/auth/secret");
  getSessionSecret();
  const { getApiKeyPepper } = await import("./lib/api/pepper");
  getApiKeyPepper();
  const { getDemoPassword } = await import("./lib/auth/demoPassword");
  getDemoPassword();
  // Cloud Trace export. Never blocks or fails startup.
  const { initTelemetry } = await import("./lib/obs/otel");
  await initTelemetry();
}
