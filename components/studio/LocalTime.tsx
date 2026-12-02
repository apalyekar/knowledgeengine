"use client";

import { useSyncExternalStore } from "react";

const subscribe = () => () => {};

function format(date: Date, dateOnly: boolean, timeZone: string | undefined): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    ...(dateOnly ? {} : { hour: "numeric", minute: "2-digit" }),
    ...(timeZone ? { timeZone } : {}),
  }).format(date);
}

/**
 * A timestamp in the viewer's own time zone. The server render shows the date in UTC so the first paint
 * matches on both sides, then the client shows the local date and time.
 */
export function LocalTime({ iso, dateOnly = false }: { iso: string; dateOnly?: boolean }) {
  const time = Date.parse(iso);
  const valid = !Number.isNaN(time);
  const text = useSyncExternalStore(
    subscribe,
    () => (valid ? format(new Date(time), dateOnly, undefined) : ""),
    () => (valid ? format(new Date(time), true, "UTC") : ""),
  );
  if (!valid) return null;
  return (
    <time dateTime={iso} className="tabular-nums">
      {text}
    </time>
  );
}
