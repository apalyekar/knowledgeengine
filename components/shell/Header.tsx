import Link from "next/link";
import { can } from "@/lib/auth/permissions";
import type { Persona } from "@/lib/auth/personas";
import { HEADER, PRODUCT_NAME, ROLE_LABELS } from "@/lib/copy/shell";
import { HeaderSearch, HelpMenu, PersonaMenu, TourButton } from "./HeaderControls";
import { LogoMark } from "./LogoMark";

type HeaderProps = {
  persona: Persona;
  /** The member chat uses a simpler header without search or the tour. */
  variant?: "app" | "chat";
};

export function DemoBadge() {
  return (
    <span
      title={HEADER.demoBadgeTooltip}
      className="hidden h-6 items-center rounded-md border border-line bg-canvas px-2 text-caption font-semibold text-ink-secondary sm:inline-flex"
    >
      {HEADER.demoBadge}
    </span>
  );
}

export function Brand({ href }: { href: string }) {
  return (
    <Link
      href={href}
      aria-label={HEADER.home}
      className="inline-flex items-center gap-2 rounded-md text-lead font-semibold text-ink"
    >
      <LogoMark />
      <span aria-hidden="true">{PRODUCT_NAME}</span>
    </Link>
  );
}

/** Spec 8.0 standard header: full width, 56 px, white, 1 px bottom border. */
export function Header({ persona, variant = "app" }: HeaderProps) {
  const showSearch = variant === "app" && can(persona.role, "viewLibrary");
  return (
    <header className="sticky top-0 z-40 h-(--header-height) shrink-0 border-b border-line bg-surface">
      <div className="flex h-full items-center gap-4 px-4">
        <div className="flex shrink-0 items-center md:w-[calc(var(--nav-width)-16px)]">
          <Brand href={persona.home} />
        </div>
        <div className="flex min-w-0 flex-1 justify-center">{showSearch ? <HeaderSearch /> : null}</div>
        <div className="flex shrink-0 items-center gap-1">
          <DemoBadge />
          {variant === "app" ? <TourButton /> : null}
          <HelpMenu showApiDocs={can(persona.role, "manageKeys")} />
          <PersonaMenu name={persona.name} roleLabel={ROLE_LABELS[persona.role]} />
        </div>
      </div>
    </header>
  );
}
