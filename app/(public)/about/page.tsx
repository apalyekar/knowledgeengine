import type { Metadata } from "next";
import { PublicPage } from "@/components/shell/PublicPage";
import { PUBLIC_PAGES } from "@/lib/copy/shell";

export const metadata: Metadata = { title: PUBLIC_PAGES.about.title };

export default function AboutPage() {
  return <PublicPage {...PUBLIC_PAGES.about} />;
}
