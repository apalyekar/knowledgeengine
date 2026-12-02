"use client";

import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Circle, CircleCheck, X } from "lucide-react";
import { ConfirmAction } from "@/components/platform/ConfirmAction";
import { Notice } from "@/components/studio/Notice";
import { Button } from "@/components/ui/button";
import { personaById } from "@/lib/auth/personas";
import { SKIP_COPY } from "@/lib/copy/platform";
import { TOUR_COPY } from "@/lib/copy/tour";
import { TOUR_STEPS, type TourProgress } from "@/lib/tour/steps";
import { cn } from "@/lib/utils";
import { TOUR_OPEN_EVENT } from "./HeaderControls";
import { ICON_INLINE } from "./icons";

const STORAGE_KEY = "answer-engine:tour-dismissed";
const listeners = new Set<() => void>();
let memoryValue: boolean | undefined;

function readDismissed(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

/** Remembers per viewer whether the tour is hidden. Without storage it still works for this page view. */
function writeDismissed(value: boolean) {
  try {
    if (value) window.localStorage.setItem(STORAGE_KEY, "1");
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage can be unavailable (private mode, blocked site data).
  }
  memoryValue = value;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY) {
      memoryValue = undefined;
      listener();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

function getSnapshot(): boolean {
  if (memoryValue === undefined) memoryValue = readDismissed();
  return memoryValue;
}

/** The server never renders the panel; it opens after hydration unless the viewer hid it. */
const getServerSnapshot = () => true;

/**
 * Wide enough to dock the tour as a column and still leave the screen's own layout its full width (spec 8.0
 * screens need about 960 px beside the navigation). Narrower screens open the tour only on request.
 */
// copy-lint-ignore: a media query, not user facing text.
const WIDE_QUERY = "(min-width: 1536px)";

function subscribeWide(listener: () => void) {
  const mq = window.matchMedia(WIDE_QUERY);
  mq.addEventListener("change", listener);
  return () => mq.removeEventListener("change", listener);
}
const getWide = () => window.matchMedia(WIDE_QUERY).matches;
const getServerWide = () => false;

/**
 * Opened from the header during this visit (kept across client navigation). On narrow screens this, not sign
 * in, is what opens the tour.
 */
let openedThisVisit = false;

const firstName = (personaId: string) => personaById(personaId)?.name.replace(/^Dr\.\s+/, "").split(/\s+/)[0] ?? personaId;

type TourState = { steps: TourProgress; showcase: boolean } | null;

/**
 * Spec 7.2 guided tour: a checklist beside the screen, shown on sign in until the viewer hides it, reopened
 * with Tour in the header. Steps tick from the workspace's audit log; each offers "Switch to {name}".
 */
export function TourPanel({ personaId }: { personaId: string }) {
  const dismissed = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const wide = useSyncExternalStore(subscribeWide, getWide, getServerWide);
  // On sign in the tour opens by itself only where it docks beside the content; it never covers a screen's
  // actions unless the viewer opened it.
  const [opened, setOpened] = useState(() => openedThisVisit);
  const open = !dismissed && (wide || opened);
  const pathname = usePathname();
  const router = useRouter();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [state, setState] = useState<TourState>(null);
  const [failed, setFailed] = useState(false);
  const [switching, setSwitching] = useState<string | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  const refresh = useCallback(() => setVersion((v) => v + 1), []);

  // Reload progress whenever the panel is open and the screen changes, the tab regains focus, or an action ran.
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    fetch("/api/internal/tour", { signal: controller.signal, cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as { steps: TourProgress; showcase: boolean };
        setState({ steps: data.steps, showcase: data.showcase });
        setFailed(false);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [open, pathname, version]);

  useEffect(() => {
    const onFocus = () => {
      if (document.visibilityState === "visible") refresh();
    };
    document.addEventListener("visibilitychange", onFocus);
    return () => document.removeEventListener("visibilitychange", onFocus);
  }, [refresh]);

  useEffect(() => {
    const onOpen = () => {
      openedThisVisit = true;
      setOpened(true);
      writeDismissed(false);
      refresh();
      requestAnimationFrame(() => headingRef.current?.focus());
    };
    window.addEventListener(TOUR_OPEN_EVENT, onOpen);
    return () => window.removeEventListener(TOUR_OPEN_EVENT, onOpen);
  }, [refresh]);

  function hide() {
    openedThisVisit = false;
    setOpened(false);
    writeDismissed(true);
    requestAnimationFrame(() => {
      // The Tour button is hidden on narrow screens; then focus the help menu, which also opens the tour, or the page.
      const visible = (el: HTMLElement | null) => (el && el.getClientRects().length > 0 ? el : null);
      const target =
        visible(document.querySelector<HTMLElement>("[data-tour-button]")) ??
        visible(document.querySelector<HTMLElement>("[data-testid='help-menu']")) ??
        document.getElementById("main");
      target?.focus();
    });
  }

  async function switchTo(id: string) {
    setSwitching(id);
    setSwitchError(null);
    try {
      const res = await fetch("/api/internal/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ personaId: id }),
      });
      const data = (await res.json().catch(() => null)) as { home?: string; error?: string } | null;
      if (!res.ok || !data?.home) throw new Error(data?.error ?? "failed");
      // A full load: the header, navigation and every screen depend on who is signed in.
      window.location.assign(data.home);
      return;
    } catch {
      setSwitchError(TOUR_COPY.switchFailed);
      setSwitching(null);
    }
  }

  if (!open) return null;

  const progress = new Map((state?.steps ?? []).map((s) => [s.step, s.done]));
  const required = TOUR_STEPS.filter((s) => !s.optional);
  const doneCount = required.filter((s) => progress.get(s.step)).length;

  return (
    <aside
      aria-labelledby="tour-title"
      data-testid="tour-panel"
      onKeyDown={(e) => {
        if (e.key === "Escape") hide();
      }}
      className="fixed top-(--header-height) right-0 bottom-0 z-30 flex w-full max-w-sm flex-col border-l border-line bg-surface 2xl:sticky 2xl:z-auto 2xl:h-[calc(100dvh-var(--header-height))] 2xl:w-80 2xl:max-w-none 2xl:shrink-0 2xl:self-start"
    >
      <div className="flex items-start justify-between gap-2 border-b border-line px-4 py-3">
        <div className="min-w-0">
          <h2 id="tour-title" ref={headingRef} tabIndex={-1} className="text-lead font-semibold text-ink outline-none">
            {TOUR_COPY.title}
          </h2>
          <p className="text-caption text-ink-secondary" aria-live="polite" data-testid="tour-progress">
            {state ? TOUR_COPY.progress(doneCount, required.length) : " "}
          </p>
        </div>
        <Button variant="ghost" size="icon-sm" aria-label={TOUR_COPY.hide} onClick={hide}>
          <X {...ICON_INLINE} />
        </Button>
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-3">
        <p className="text-dense text-ink-secondary">{TOUR_COPY.intro}</p>
        {state?.showcase ? <Notice className="mt-3 text-dense">{TOUR_COPY.showcase}</Notice> : null}
        {failed ? <Notice className="mt-3 text-dense">{TOUR_COPY.loadError}</Notice> : null}
        {switchError ? (
          <Notice tone="danger" className="mt-3 text-dense">
            {switchError}
          </Notice>
        ) : null}

        <ol className="mt-3 flex flex-col">
          {TOUR_STEPS.map(({ step, personaIds, optional }) => {
            const done = progress.get(step) === true;
            const copy = TOUR_COPY.steps[step];
            return (
              <li key={step} data-testid={`tour-step-${step}`} data-done={done} className="flex gap-3 border-b border-line py-3 last:border-b-0">
                <span className={cn("mt-0.5 shrink-0", done ? "text-success" : "text-ink-muted")}>
                  {done ? <CircleCheck {...ICON_INLINE} /> : <Circle {...ICON_INLINE} />}
                </span>
                <div className="flex min-w-0 flex-col gap-1">
                  <p className="text-caption font-semibold text-ink-secondary">
                    {copy.who}
                    {optional ? `, ${TOUR_COPY.optional.toLowerCase()}` : ""}
                    <span className="sr-only">. {done ? TOUR_COPY.done : TOUR_COPY.notDone}.</span>
                  </p>
                  <p className={cn("text-dense", done ? "text-ink-secondary" : "text-ink")}>{copy.text}</p>
                  <div className="mt-1 flex flex-wrap gap-2">
                    {personaIds.map((id) =>
                      id === personaId ? (
                        <span key={id} className="inline-flex h-8 items-center text-caption text-ink-muted">
                          {TOUR_COPY.current(firstName(id))}
                        </span>
                      ) : (
                        <Button
                          key={id}
                          variant="secondary"
                          size="sm"
                          disabled={switching !== null}
                          onClick={() => switchTo(id)}
                        >
                          {switching === id ? TOUR_COPY.switching : TOUR_COPY.switchTo(firstName(id))}
                        </Button>
                      ),
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
      </div>

      <div className="border-t border-line px-4 py-3">
        <ConfirmAction
          label={SKIP_COPY.label}
          help={SKIP_COPY.help}
          confirmLabel={SKIP_COPY.confirm}
          cancelLabel={SKIP_COPY.cancel}
          workingLabel={SKIP_COPY.working}
          doneMessage={SKIP_COPY.done}
          url="/api/internal/workspace/skip"
          size="sm"
          disabled={state?.showcase === true}
          onDone={() => {
            refresh();
            router.refresh();
          }}
          testId="tour-skip"
        />
      </div>
    </aside>
  );
}

