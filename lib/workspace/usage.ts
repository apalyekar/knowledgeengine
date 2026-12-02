import { getStore, type Store } from "@/lib/db/store";
import { usagePath } from "@/lib/db/paths";
import { isPresenter } from "./workspace";

export class AiCapError extends Error {
  constructor(
    public readonly scope: "workspace" | "global",
    public readonly limit: number,
  ) {
    super(scope === "workspace" ? `Workspace AI call limit of ${limit} reached for today.` : `Global AI call limit of ${limit} reached for today.`);
    this.name = "AiCapError";
  }
}

export type UsageDoc = { calls: number; day: string; workspaceId?: string };

/** Day key in UTC, `yyyy-mm-dd`. */
export function dayKey(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

function envInt(name: string, fallback: number): number {
  const n = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export const workspaceDailyCap = () => envInt("AI_CALLS_PER_WORKSPACE_DAY", 600);
export const globalDailyCap = () => envInt("AI_CALLS_GLOBAL_DAY", 6000);

/**
 * Counts AI calls against the workspace and global daily caps in one transaction. Throws AiCapError
 * without counting anything when either cap would be exceeded. Presenter workspaces skip the workspace cap.
 */
export async function chargeAi(
  wsId: string,
  calls = 1,
  opts: { store?: Store; now?: Date } = {},
): Promise<void> {
  const store = opts.store ?? getStore();
  const day = dayKey(opts.now);
  const globalPath = usagePath(day);
  const wsPath = usagePath(`${day}_${wsId}`);
  const wsCap = workspaceDailyCap();
  const globalCap = globalDailyCap();
  const exempt = isPresenter(wsId);

  for (let attempt = 0; ; attempt++) {
    try {
      await store.runTransaction(async (tx) => {
        const g = (await tx.get<UsageDoc>(globalPath)) ?? { calls: 0, day };
        const w = (await tx.get<UsageDoc>(wsPath)) ?? { calls: 0, day, workspaceId: wsId };
        if (!exempt && w.calls + calls > wsCap) throw new AiCapError("workspace", wsCap);
        if (g.calls + calls > globalCap) throw new AiCapError("global", globalCap);
        tx.set<UsageDoc>(globalPath, { ...g, calls: g.calls + calls });
        tx.set<UsageDoc>(wsPath, { ...w, calls: w.calls + calls });
      });
      return;
    } catch (e) {
      // Retry only a lost race with another request; real errors and cap errors surface at once.
      if (e instanceof AiCapError || attempt >= 4 || !/conflict|aborted/i.test(String(e))) throw e;
    }
  }
}
