import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { PUBLIC_PAGES } from "@/lib/copy/shell";
import { Brand, DemoBadge } from "./Header";
import { ICON_INLINE } from "./icons";
import { PageHeader } from "./PageHeader";

type PublicPageProps = {
  title: string;
  description: string;
  sections: readonly { heading: string; text: string }[];
};

/** Plain reading page for About, Privacy note and Accessibility. */
export function PublicPage({ title, description, sections }: PublicPageProps) {
  return (
    <>
      <header className="h-(--header-height) shrink-0 border-b border-line bg-surface">
        <div className="flex h-full items-center justify-between gap-4 px-4">
          <Brand href="/signin" />
          <DemoBadge />
        </div>
      </header>
      <main id="main" tabIndex={-1} className="flex-1 outline-none">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-8 sm:px-8">
          <Link
            href="/signin"
            className="inline-flex w-fit items-center gap-1 rounded-sm text-body font-semibold text-brand-700 hover:text-brand-800 hover:underline"
          >
            <ArrowLeft {...ICON_INLINE} />
            {PUBLIC_PAGES.backToSignIn}
          </Link>
          <PageHeader title={title} description={description} />
          <article className="flex flex-col gap-6 rounded-lg border border-line bg-surface p-6 sm:p-8">
            {sections.map((section) => (
              <section key={section.heading}>
                <h2 className="text-section font-semibold text-ink">{section.heading}</h2>
                <p className="mt-2 max-w-prose text-lead text-ink-secondary">{section.text}</p>
              </section>
            ))}
          </article>
        </div>
      </main>
    </>
  );
}
