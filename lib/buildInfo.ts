import pkg from "@/package.json";
import { FOOTER } from "@/lib/copy/shell";

/** The version alone, for example "v0.1.0". Safe to prerender. */
export function versionLabel(env: NodeJS.ProcessEnv = process.env): string {
  return `v${(env.APP_VERSION || pkg.version).replace(/^v/, "")}`;
}

/**
 * Version and environment for the footer, for example "v0.1.0 · us-central1" in the cloud. Reads the
 * environment it is given, so callers must call it at request time (STORE and GCP_REGION are set on the Cloud
 * Run service, not at build time).
 */
export function buildLabel(env: NodeJS.ProcessEnv = process.env): string {
  const environment = env.STORE === "memory" ? FOOTER.defaultEnvironment : env.GCP_REGION || FOOTER.defaultEnvironment;
  return `${versionLabel(env)} · ${environment}`;
}
