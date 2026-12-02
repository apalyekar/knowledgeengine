"use client";

import Form from "next/form";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { BookOpen, CircleHelp, Compass, Info, LogOut, Search, Users } from "lucide-react";
import { Menu, MenuContent, MenuItem, MenuLinkItem, MenuSeparator, MenuTrigger } from "@/components/ui/menu";
import { HEADER } from "@/lib/copy/shell";
import { useHydrated } from "@/components/useHydrated";
import { ICON_INLINE } from "./icons";

/** Other parts of the app (the tour panel) listen for this event. */
export const TOUR_OPEN_EVENT = "answer-engine:open-tour";

function openTour() {
  window.dispatchEvent(new CustomEvent(TOUR_OPEN_EVENT));
}

const controlFocus = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700";

export function HeaderSearch() {
  return (
    <Form action="/studio/library" role="search" className="w-full max-w-120">
      <label htmlFor="global-search" className="sr-only">
        {HEADER.searchLabel}
      </label>
      <div className="relative">
        <Search
          {...ICON_INLINE}
          className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-muted"
        />
        <input
          id="global-search"
          name="q"
          type="search"
          autoComplete="off"
          placeholder={HEADER.searchPlaceholder}
          className="h-9 w-full rounded-md border border-line-strong bg-surface pr-3 pl-9 text-body text-ink placeholder:text-ink-muted hover:border-ink-muted focus-visible:border-brand-700 focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-brand-700"
        />
      </div>
    </Form>
  );
}

export function TourButton() {
  return (
    <button
      type="button"
      data-tour-button
      onClick={openTour}
      className={`hidden h-9 items-center gap-2 rounded-md px-3 text-body font-semibold text-ink-secondary hover:bg-canvas hover:text-ink md:inline-flex ${controlFocus}`}
    >
      <Compass {...ICON_INLINE} />
      {HEADER.tour}
    </button>
  );
}

export function HelpMenu({ showApiDocs }: { showApiDocs: boolean }) {
  const ready = useHydrated();
  return (
    <Menu>
      <MenuTrigger
        aria-label={HEADER.helpMenu}
        data-testid="help-menu"
        data-ready={ready || undefined}
        className={`inline-flex size-9 items-center justify-center rounded-md text-ink-secondary hover:bg-canvas hover:text-ink data-popup-open:bg-canvas ${controlFocus}`}
      >
        <CircleHelp size={20} strokeWidth={1.75} aria-hidden="true" />
      </MenuTrigger>
      <MenuContent>
        <MenuItem onClick={openTour}>
          <Compass {...ICON_INLINE} />
          {HEADER.tour}
        </MenuItem>
        {showApiDocs ? (
          <MenuLinkItem render={<Link href="/platform/api" />}>
            <BookOpen {...ICON_INLINE} />
            {HEADER.apiDocs}
          </MenuLinkItem>
        ) : null}
        <MenuLinkItem render={<Link href="/about" />}>
          <Info {...ICON_INLINE} />
          {HEADER.aboutDemo}
        </MenuLinkItem>
      </MenuContent>
    </Menu>
  );
}

function initials(name: string): string {
  const words = name.replace(/^Dr\.\s+/, "").split(/\s+/).filter(Boolean);
  return words
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");
}

export function PersonaMenu({ name, roleLabel }: { name: string; roleLabel: string }) {
  const [signingOut, setSigningOut] = useState(false);
  const router = useRouter();
  const ready = useHydrated();

  async function signOut() {
    setSigningOut(true);
    try {
      await fetch("/api/internal/session", { method: "DELETE" });
    } finally {
      router.replace("/signin");
      router.refresh();
    }
  }

  return (
    <Menu>
      <MenuTrigger
        aria-label={HEADER.personaMenu}
        data-testid="persona-menu"
        data-ready={ready || undefined}
        className={`inline-flex h-10 items-center gap-2 rounded-md pr-2 pl-1 text-left hover:bg-canvas data-popup-open:bg-canvas ${controlFocus}`}
      >
        <span
          aria-hidden="true"
          className="inline-flex size-8 items-center justify-center rounded-full bg-brand-50 text-caption font-semibold text-brand-800"
        >
          {initials(name)}
        </span>
        <span className="hidden flex-col lg:flex">
          <span className="text-dense font-semibold text-ink">{name}</span>
          <span className="text-caption text-ink-secondary">{roleLabel}</span>
        </span>
      </MenuTrigger>
      <MenuContent className="min-w-64">
        <div className="px-2 pt-1.5 pb-2">
          <p className="text-caption text-ink-muted">{HEADER.signedInAs}</p>
          <p className="text-body font-semibold text-ink">{name}</p>
          <p className="text-dense text-ink-secondary">{roleLabel}</p>
        </div>
        <MenuSeparator />
        <MenuLinkItem render={<Link href="/signin" />}>
          <Users {...ICON_INLINE} />
          {HEADER.switchUser}
        </MenuLinkItem>
        <MenuItem onClick={signOut} disabled={signingOut} closeOnClick={false}>
          <LogOut {...ICON_INLINE} />
          {signingOut ? HEADER.signingOut : HEADER.signOut}
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}
