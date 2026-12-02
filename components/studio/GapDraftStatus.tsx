import Link from "next/link";
import type { Role } from "@/lib/auth/personas";
import { GAPS_SCREEN } from "@/lib/copy/gaps";
import type { GapView } from "@/lib/gaps/gaps";
import { unitHref } from "@/lib/studio/access";
import { UnitBadge } from "./UnitBadge";

/** A gap's draft: its working status, whether it is only a note, and a link the viewer's role can open. */
export function GapDraftStatus({ gap, role, label }: { gap: GapView; role: Role; label?: string }) {
  const draft = gap.draft;
  if (!draft) return null;
  return (
    <div className="flex flex-col items-start gap-1.5" data-testid="gap-draft">
      <div className="flex flex-wrap items-center gap-2">
        {label ? <span className="text-dense font-semibold text-ink-secondary">{label}</span> : null}
        <UnitBadge unit={draft} />
        {gap.draftKind === "note" ? <span className="text-dense text-ink-secondary">{GAPS_SCREEN.noteDraft}</span> : null}
      </div>
      <Link href={unitHref(role, draft.id)} className="rounded-sm text-dense font-semibold text-brand-700 hover:text-brand-800 hover:underline">
        {GAPS_SCREEN.openDraft}
        <span className="sr-only">: {draft.title}</span>
      </Link>
    </div>
  );
}
