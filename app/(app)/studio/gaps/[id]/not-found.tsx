import Link from "next/link";
import { PageHeader } from "@/components/shell/PageHeader";
import { buttonVariants } from "@/components/ui/button";
import { GAPS_SCREEN } from "@/lib/copy/gaps";
import { NAV } from "@/lib/copy/shell";

/** An unknown or removed question id: a 404 with a way back to the list. */
export default function GapNotFound() {
  return (
    <>
      <PageHeader
        title={GAPS_SCREEN.detailTitle}
        description={GAPS_SCREEN.detailNotFound}
        breadcrumb={[{ label: NAV.groups.studio }, { label: NAV.items.gaps, href: "/studio/gaps" }, { label: GAPS_SCREEN.detailTitle }]}
      />
      <Link href="/studio/gaps" className={buttonVariants({ variant: "secondary", className: "self-start" })}>
        {GAPS_SCREEN.backToList}
      </Link>
    </>
  );
}
