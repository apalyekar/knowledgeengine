import { ws } from "@/lib/db/paths";
import { getStore } from "@/lib/db/store";
import type { Source, Unit } from "@/lib/domain/schemas";
import { getCurrentWorkspace } from "@/lib/workspace/current";

/**
 * Browser tab titles for detail pages: the unit or source name, then the screen (QA finding: generic titles).
 * The proxy has already checked the role for the path. Any failure, or an unknown id, falls back to the screen.
 */
export async function unitPageTitle(id: string, screen: string, which: "working" | "published" = "working"): Promise<string> {
  try {
    const { wsId } = await getCurrentWorkspace();
    const unit = await getStore().get<Unit>(ws(wsId).unit(id));
    // The library shows only what channels serve, so its title never names an unpublished working copy.
    const name = which === "published" ? (unit?.status !== "retired" ? unit?.published?.title : undefined) : unit?.title;
    return name ? `${name} · ${screen}` : screen;
  } catch {
    return screen;
  }
}

export async function sourcePageTitle(id: string, screen: string): Promise<string> {
  try {
    const { wsId } = await getCurrentWorkspace();
    const source = await getStore().get<Source>(ws(wsId).source(id));
    return source?.title ? `${source.title} · ${screen}` : screen;
  } catch {
    return screen;
  }
}

/** The changed document's name for a Document changes detail page. */
export async function driftPageTitle(alertId: string, screen: string): Promise<string> {
  try {
    const { wsId } = await getCurrentWorkspace();
    const alert = await getStore().get<{ sourceId: string }>(ws(wsId).driftAlert(alertId));
    const source = alert ? await getStore().get<Source>(ws(wsId).source(alert.sourceId)) : null;
    return source?.title ? `${source.title} · ${screen}` : screen;
  } catch {
    return screen;
  }
}
