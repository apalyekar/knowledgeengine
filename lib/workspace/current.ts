import { cookies, headers } from "next/headers";
import { connection } from "next/server";
import { WORKSPACE_COOKIE, WORKSPACE_HEADER, WORKSPACE_ID_PATTERN } from "./cookie";
import { getStore } from "@/lib/db/store";
import { seedWorkspace } from "./seed";
import { ensureWorkspace, SHOWCASE_ID, type WorkspaceResolution } from "./workspace";

/**
 * Resolves (and on first request creates and seeds) the visitor's workspace in a Server Component or route handler.
 * Call it inside a Suspense boundary. The proxy is the single resolver: it sets x-ae-ws on every request it
 * matches (all (app) screens, /chat and /api/internal). Only routes outside the proxy matcher fall back to
 * the ae_ws cookie, and only when its value is well formed.
 */
export async function getCurrentWorkspace(): Promise<WorkspaceResolution> {
  await connection();
  let id = (await headers()).get(WORKSPACE_HEADER) ?? undefined;
  if (!id) {
    const cookie = (await cookies()).get(WORKSPACE_COOKIE)?.value;
    if (cookie && (cookie === SHOWCASE_ID || WORKSPACE_ID_PATTERN.test(cookie))) id = cookie;
  }
  if (!id) {
    throw new Error("No workspace id: this route is not covered by the proxy matcher and has no valid ae_ws cookie.");
  }
  return ensureWorkspace(id, getStore(), new Date(), { seed: seedWorkspace });
}
