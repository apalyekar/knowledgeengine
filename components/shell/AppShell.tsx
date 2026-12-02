import type { ReactNode } from "react";
import { can } from "@/lib/auth/permissions";
import type { Persona } from "@/lib/auth/personas";
import { SKIP_TO_CONTENT } from "@/lib/copy/shell";
import { navForRole } from "@/lib/nav";
import { Footer } from "./Footer";
import { Header } from "./Header";
import { LeftNav } from "./LeftNav";
import { TourPanel } from "./TourPanel";

export function SkipLink() {
  return (
    <a
      href="#main"
      className="sr-only rounded-md bg-surface px-3 py-2 text-body font-semibold text-brand-700 focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50"
    >
      {SKIP_TO_CONTENT}
    </a>
  );
}

/** Header above, left nav, content and the guided tour below, footer at the bottom (spec 8.0 layout, spec 7.2 tour). */
export function AppShell({ persona, owner = false, children }: { persona: Persona; owner?: boolean; children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col">
      <SkipLink />
      <Header persona={persona} />
      <div className="flex flex-1">
        <LeftNav groups={navForRole(persona.role, { owner })} />
        <main id="main" tabIndex={-1} className="min-w-0 flex-1 outline-none">
          <div className="mx-auto flex w-full max-w-320 flex-col gap-6 p-6 xl:p-8">{children}</div>
        </main>
        <TourPanel personaId={persona.id} />
      </div>
      <Footer showApiDocs={can(persona.role, "manageKeys")} />
    </div>
  );
}

/** Neutral placeholder with the same frame, shown while the session is read. */
export function AppShellSkeleton() {
  return (
    <div className="flex min-h-dvh flex-col" aria-busy="true">
      <div className="h-(--header-height) border-b border-line bg-surface" />
      <div className="flex flex-1">
        <div className="hidden w-(--nav-width) shrink-0 border-r border-line bg-surface md:block" />
        <div className="mx-auto flex w-full min-w-0 max-w-320 flex-1 flex-col gap-3 p-6 xl:p-8">
          <div className="h-8 w-56 animate-pulse rounded-md bg-line" />
          <div className="h-5 w-96 max-w-full animate-pulse rounded-md bg-line" />
        </div>
      </div>
    </div>
  );
}
