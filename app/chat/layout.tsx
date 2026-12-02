import { Suspense, type ReactNode } from "react";
import { SkipLink } from "@/components/shell/AppShell";
import { Footer } from "@/components/shell/Footer";
import { Header } from "@/components/shell/Header";
import { can } from "@/lib/auth/permissions";
import { requirePageAccess } from "@/lib/auth/page";

async function ChatFrame({ children }: { children: ReactNode }) {
  const session = await requirePageAccess(["askMember"]);
  return (
    <>
      <Header persona={session.persona} variant="chat" />
      <main id="main" tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none">
        <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col px-4 pt-4 text-lead sm:px-6 sm:pt-6">{children}</div>
      </main>
      {/* In a short window (a phone keyboard open) the footer steps aside so the conversation keeps its room. */}
      <div className="shrink-0 [@media(max-height:560px)]:hidden">
        <Footer showApiDocs={can(session.role, "manageKeys")} />
      </div>
    </>
  );
}

/**
 * Member chat: a simpler member facing layout with no left nav, usable at phone width (spec 8.0). It is exactly
 * the window's height (dynamic viewport units, so mobile browser bars and the keyboard are accounted for) and
 * never scrolls itself: the chat scrolls its conversation above the question box.
 */
export default function ChatLayout({ children }: { children: ReactNode }) {
  return (
    <div className="relative flex h-dvh flex-col overflow-hidden">
      <SkipLink />
      <Suspense
        fallback={
          <>
            <div className="h-(--header-height) border-b border-line bg-surface" aria-busy="true" />
            <div className="flex-1" />
            <Footer />
          </>
        }
      >
        <ChatFrame>{children}</ChatFrame>
      </Suspense>
    </div>
  );
}
