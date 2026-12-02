/**
 * A short, plain summary of a browser's user agent, for the visitor log: browser, system and kind of device, for
 * example "Chrome on Windows, desktop". Only the summary is stored, never the full user agent string. Order
 * matters below: Edge, Opera and Samsung Internet also say Chrome, and Chrome also says Safari.
 */

const BROWSERS: readonly [RegExp, string][] = [
  [/\bEdg(e|A|iOS)?\//, "Edge"],
  [/\b(OPR|Opera)\//, "Opera"],
  [/\bSamsungBrowser\//, "Samsung Internet"],
  [/\b(Firefox|FxiOS)\//, "Firefox"],
  [/\b(Chrome|CriOS|Chromium)\//, "Chrome"],
  [/\bVersion\/[\d.]+.*\bSafari\//, "Safari"],
];

function browserOf(ua: string): string | null {
  for (const [pattern, name] of BROWSERS) if (pattern.test(ua)) return name;
  return null;
}

function systemOf(ua: string): string | null {
  if (/\b(iPhone|iPod)\b/.test(ua)) return "iOS";
  if (/\biPad\b/.test(ua)) return "iPadOS";
  if (/\bAndroid\b/.test(ua)) return "Android";
  if (/\bCrOS\b/.test(ua)) return "ChromeOS";
  if (/\bWindows\b/.test(ua)) return "Windows";
  if (/\bMac OS X\b|\bMacintosh\b/.test(ua)) return "macOS";
  if (/\bLinux\b/.test(ua)) return "Linux";
  return null;
}

function deviceOf(ua: string, system: string | null): string {
  if (system === "iPadOS" || /\bTablet\b/.test(ua) || (system === "Android" && !/\bMobile\b/.test(ua))) return "tablet";
  if (system === "iOS" || /\bMobile\b/.test(ua)) return "phone";
  return "desktop";
}

/** For example "Firefox on Linux, desktop". An empty or unknown user agent reads "Unknown browser". */
export function summarizeUserAgent(ua: string | null | undefined): string {
  const value = (ua ?? "").slice(0, 512);
  if (!value.trim()) return "Unknown browser";
  if (/\b(bot|crawler|spider|curl|wget|python|undici)\b/i.test(value) && !browserOf(value)) return "Automated client";
  const browser = browserOf(value) ?? "Unknown browser";
  const system = systemOf(value);
  const device = deviceOf(value, system);
  return system ? `${browser} on ${system}, ${device}` : `${browser}, ${device}`;
}
