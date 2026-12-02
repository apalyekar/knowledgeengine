import "server-only";
import { cookies } from "next/headers";
import { PAGE_SIZE, TEST_PAGE_SIZE_COOKIE } from "./paging";

/**
 * Only on the browser test server (E2E_PAGE_SIZE_COOKIE=1, set in playwright.config.ts) with the in memory
 * store, never in a production build.
 */
export function testPageSizeEnabled(): boolean {
  return process.env.E2E_PAGE_SIZE_COOKIE === "1" && process.env.STORE === "memory" && process.env.NODE_ENV !== "production";
}

/** Rows per page for list screens: always 25, except a test page size on the browser test server. */
export async function listPageSize(): Promise<number> {
  if (!testPageSizeEnabled()) return PAGE_SIZE;
  const raw = (await cookies()).get(TEST_PAGE_SIZE_COOKIE)?.value;
  const n = Number.parseInt(raw ?? "", 10);
  return Number.isInteger(n) && n >= 1 && n <= 100 ? n : PAGE_SIZE;
}
