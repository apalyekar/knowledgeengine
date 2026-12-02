import { Suspense, type ReactNode } from "react";
import { AppShell, AppShellSkeleton } from "@/components/shell/AppShell";
import { isOwnerSessionLive, requirePageSession } from "@/lib/auth/page";
import { getCurrentWorkspace } from "@/lib/workspace/current";

async function SignedInShell({ children }: { children: ReactNode }) {
  const session = await requirePageSession();
  // Creates the visitor's workspace on a first visit; screens read it again where they need the id.
  await getCurrentWorkspace();
  return <AppShell persona={session.persona} owner={await isOwnerSessionLive(session)}>{children}</AppShell>;
}

/** Every studio, channel and platform screen. The proxy already sent visitors without a session to sign in. */
export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={<AppShellSkeleton />}>
      <SignedInShell>{children}</SignedInShell>
    </Suspense>
  );
}
