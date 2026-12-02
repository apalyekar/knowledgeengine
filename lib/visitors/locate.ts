import "server-only";
import { isIP } from "node:net";

/**
 * Approximate location of a sign in, for the owner only visitor log. Best effort and never in the way: one
 * request with a 2 second timeout, no retries, and any failure leaves the location blank. The address is used for
 * this one lookup and is never stored or logged; only the city, region and country are kept.
 *
 * The live locator is ipwho.is (owner decision 2026-12-01): free, no key, HTTPS, commercial use
 * allowed on the free plan, 1,000 requests a day. Browser geolocation is not used, since it asks for permission.
 */

export type Location = { city?: string; region?: string; country?: string };

/** Looks up an address. Resolves to null when nothing is known; may reject, and the caller swallows it. */
export type Locator = (address: string, signal: AbortSignal) => Promise<Location | null>;

export const LOOKUP_TIMEOUT_MS = 2000;

const IPWHO_URL = "https://ipwho.is/";

const ipv4Parts = (address: string) => address.split(".").map(Number);

function publicIpv4(address: string): boolean {
  const [a = 0, b = 0, c = 0] = ipv4Parts(address);
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false; // this network, private, loopback, multicast and reserved
  if (a === 100 && b >= 64 && b <= 127) return false; // carrier grade NAT
  if (a === 169 && b === 254) return false; // link local
  if (a === 172 && b >= 16 && b <= 31) return false; // private
  if (a === 192 && b === 168) return false; // private
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false; // protocol assignments, documentation
  if (a === 192 && b === 88 && c === 99) return false; // former 6to4 relay anycast
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
  if (a === 198 && b === 51 && c === 100) return false; // documentation
  if (a === 203 && b === 0 && c === 113) return false; // documentation
  return true;
}

/**
 * Whether an address is worth looking up: a public IPv4 or IPv6 address. Private, loopback, link local,
 * documentation and other reserved ranges, and anything that is not an address at all, are skipped.
 */
export function isPublicAddress(address: string | null | undefined): boolean {
  const value = (address ?? "").trim();
  const kind = isIP(value);
  if (kind === 4) return publicIpv4(value);
  if (kind !== 6) return false;
  const lower = value.toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (mapped) return publicIpv4(mapped[1]!);
  if (lower === "::" || lower === "::1") return false;
  if (/^::[0-9a-f]/.test(lower) || /^::$/.test(lower)) return false; // IPv4 compatible and other reserved
  if (/^100::/.test(lower) || /^100:0{0,4}:0{0,4}:0{0,4}:/.test(lower)) return false; // discard only
  if (/^2001:0{0,4}:/.test(lower)) return false; // Teredo
  if (/^2002:/.test(lower)) return false; // 6to4
  if (/^f[cd]/.test(lower)) return false; // unique local
  if (/^fe[89ab]/.test(lower)) return false; // link local
  if (/^ff/.test(lower)) return false; // multicast
  if (/^2001:0?db8:/.test(lower)) return false; // documentation
  return true;
}

/** Keeps a short plain place name: printable characters only, at most 80. */
function placeName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const clean = value.replace(/[\u0000-\u001f\u007f<>]/g, "").trim().slice(0, 80);
  return clean || undefined;
}

/** ipwho.is: GET https://ipwho.is/{address}?fields=success,city,region,country */
export const ipwhoLocator: Locator = async (address, signal) => {
  const url = `${IPWHO_URL}${encodeURIComponent(address)}?fields=success,city,region,country`;
  const res = await fetch(url, { signal, headers: { accept: "application/json" }, cache: "no-store" });
  if (!res.ok) return null;
  const body = (await res.json()) as Record<string, unknown>;
  if (body?.success !== true) return null;
  const location: Location = { city: placeName(body.city), region: placeName(body.region), country: placeName(body.country) };
  return location.city || location.region || location.country ? location : null;
};

/** Browser tests and local runs: a fixed made up place, no network (IP_LOOKUP=fake, never in production). */
export const FAKE_LOCATION: Location = { city: "Testville", region: "Test Region", country: "Testland" };
const fakeLocator: Locator = async () => FAKE_LOCATION;

let override: Locator | null = null;

/** Test hook: replace the locator (pass null to restore). Unit tests never reach the network. */
export function setLocator(locator: Locator | null): void {
  override = locator;
}

type Mode = "live" | "fake" | "off";

function mode(): Mode {
  const value = process.env.IP_LOOKUP;
  if (value === "off") return "off";
  if (value === "fake" && process.env.NODE_ENV !== "production") return "fake";
  return "live";
}

/**
 * The approximate location of an address, or null. Never throws and never takes much longer than
 * LOOKUP_TIMEOUT_MS. The live service is called only for public addresses.
 */
export async function locate(address: string, timeoutMs: number = LOOKUP_TIMEOUT_MS): Promise<Location | null> {
  const m = mode();
  if (m === "off") return null;
  const locator = override ?? (m === "fake" ? fakeLocator : ipwhoLocator);
  // The fake locator answers for any address, so a browser test on localhost still sees a location.
  if (m !== "fake" && !isPublicAddress(address)) return null;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(null);
    }, timeoutMs);
  });
  try {
    return await Promise.race([locator(address, controller.signal).catch(() => null), timeout]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
