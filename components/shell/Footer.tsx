import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { buildLabel, versionLabel } from "@/lib/buildInfo";
import { FOOTER } from "@/lib/copy/shell";

const API_DOCS = { href: "/platform/api", label: FOOTER.apiDocs };
const LINKS = [
  { href: "/about", label: FOOTER.about },
  { href: "/accessibility", label: FOOTER.accessibility },
  { href: "/privacy", label: FOOTER.privacy },
];

/**
 * The environment comes from the running service, not the build, so it is read at request time in a dynamic
 * hole; the rest of the page stays prerendered and shows the version until it streams in.
 */
async function BuildLabel() {
  await connection();
  return <>{buildLabel()}</>;
}

/**
 * Spec 8.0 standard footer: 40 px, canvas background, 1 px top border, 12 px text.
 * Text uses the secondary ink because muted ink on canvas falls short of WCAG AA.
 * API docs is listed only for roles that manage keys (the API screen is admin only).
 */
export function Footer({ showApiDocs = false }: { showApiDocs?: boolean }) {
  const links = showApiDocs ? [LINKS[0], API_DOCS, ...LINKS.slice(1)] : LINKS;
  return (
    <footer className="border-t border-line bg-canvas text-caption text-ink-secondary">
      <div className="flex min-h-(--footer-height) flex-wrap items-center justify-between gap-x-6 gap-y-1 px-6 py-2 sm:px-8">
        <p>{FOOTER.notice}</p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <nav aria-label={FOOTER.linksLabel}>
            <ul className="flex flex-wrap items-center gap-x-4 gap-y-1">
              {links.map((link) => (
                <li key={link.href}>
                  <Link href={link.href} className="rounded-sm underline-offset-2 hover:text-ink hover:underline">
                    {link.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
          <span className="font-mono tabular-nums" data-testid="build-label">
            <Suspense fallback={versionLabel()}>
              <BuildLabel />
            </Suspense>
          </span>
        </div>
      </div>
    </footer>
  );
}
