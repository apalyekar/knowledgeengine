import type { ReactNode } from "react";
import { SkipLink } from "@/components/shell/AppShell";
import { Footer } from "@/components/shell/Footer";

/** Sign in and the public information pages. The standard footer appears here too (spec 8.0). */
export default function PublicLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col">
      <SkipLink />
      {children}
      <Footer />
    </div>
  );
}
