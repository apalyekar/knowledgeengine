import { randomBytes } from "node:crypto";

export const WORKSPACE_COOKIE = "ae_ws";
/** Set by the proxy on a visitor's first request so server code sees the new id before the cookie round trips. */
export const WORKSPACE_HEADER = "x-ae-ws";
export const WORKSPACE_COOKIE_MAX_AGE_SEC = 7 * 24 * 60 * 60;
export const WORKSPACE_ID_PATTERN = /^[a-z0-9]{16,64}$/;

export function newWorkspaceId(): string {
  return randomBytes(12).toString("hex");
}
