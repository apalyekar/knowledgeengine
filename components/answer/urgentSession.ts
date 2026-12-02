import { useSyncExternalStore } from "react";

/**
 * Remembers, for this browser tab, that the member chat served the urgent safety message (spec section 10:
 * "every following answer in the session"). It survives "Start a new chat" and a reload, and holds only the
 * approved safety lines and their language, never the member's question. Storage can be unavailable (private
 * mode, blocked site data); the flag then lasts for this page view.
 */
export type UrgentPin = { language: "en" | "es"; verbatim: string[][] };

const KEY = "answer-engine:chat-urgent";
const listeners = new Set<() => void>();
let cache: UrgentPin | null | undefined;

function parse(raw: string | null): UrgentPin | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<UrgentPin>;
    const okLanguage = v.language === "en" || v.language === "es";
    const okLines =
      Array.isArray(v.verbatim) &&
      v.verbatim.length > 0 &&
      v.verbatim.every((lines) => Array.isArray(lines) && lines.every((l) => typeof l === "string"));
    return okLanguage && okLines ? { language: v.language!, verbatim: v.verbatim! } : null;
  } catch {
    return null;
  }
}

function read(): UrgentPin | null {
  if (cache !== undefined) return cache;
  try {
    cache = parse(window.sessionStorage.getItem(KEY));
  } catch {
    cache = null;
  }
  return cache;
}

export function rememberUrgent(pin: UrgentPin): void {
  cache = pin;
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify(pin));
  } catch {
    // Kept in memory for this page view.
  }
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The remembered safety message, or null. Null during the server render and hydration. */
export function useUrgentPin(): UrgentPin | null {
  return useSyncExternalStore(subscribe, read, () => null);
}
