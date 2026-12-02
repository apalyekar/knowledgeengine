import type { Metadata } from "next";
import { PublicPage } from "@/components/shell/PublicPage";
import { PUBLIC_PAGES } from "@/lib/copy/shell";

export const metadata: Metadata = { title: PUBLIC_PAGES.accessibility.title };

export default function AccessibilityPage() {
  return <PublicPage {...PUBLIC_PAGES.accessibility} />;
}
