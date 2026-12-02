import { getAi } from "@/lib/ai/ai";
import { TRACE_COPY, kbName } from "@/lib/copy/answer";
import { AiCapError } from "@/lib/workspace/usage";
import type { Intent, Kb, TraceStep } from "@/lib/domain/schemas";
import { ROUTER_SYSTEM, RouterSchema, routerUser } from "@/lib/prompts/router";
import { bm25 } from "./bm25";

const KB_BY_DOMAIN: Record<string, Kb> = { pharmacy: "pharmacy", "member services": "member_services" };

const kbOfIntent = (i: Intent): Kb | undefined => KB_BY_DOMAIN[i.domain.trim().toLowerCase().replace(/[_-]+/g, " ")];

/**
 * The fallback when the model cannot be used: the knowledge base of the intent whose label and example
 * questions best match the question by BM25. No match at all means "none".
 */
export function deterministicKb(question: string, intents: Intent[]): Kb | "none" {
  const docs = intents.map((i, n) => ({ id: String(n), text: `${i.label}\n${i.subtopic}\n${i.exampleQuestions.join("\n")}` }));
  const best = bm25(docs, question, 1)[0];
  return (best && kbOfIntent(intents[Number(best.id)])) || "none";
}

/** Picks the knowledge base for a question, with the trace step that records how. Never throws for a model failure. */
export async function routeKbTraced(
  question: string,
  intents: Intent[],
  wsId: string,
): Promise<{ kb: Kb | "none"; step: TraceStep }> {
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  try {
    const { data } = await getAi().generate({
      system: ROUTER_SYSTEM,
      user: routerUser(question, intents),
      schema: RouterSchema,
      temperature: 0,
      wsId,
    });
    return {
      kb: data.kb,
      step: { name: "router", startedAt, ms: Date.now() - t0, status: "ok", detail: TRACE_COPY.routedTo(kbName(data.kb)) },
    };
  } catch (e) {
    // The daily AI cap is a decision for the caller, not a reason to guess a knowledge base.
    if (e instanceof AiCapError) throw e;
    const kb = deterministicKb(question, intents);
    return {
      kb,
      step: {
        name: "router",
        startedAt,
        ms: Date.now() - t0,
        status: "error",
        detail: TRACE_COPY.routerFallbackMatch(kbName(kb)),
      },
    };
  }
}

export async function routeKb(question: string, intents: Intent[], wsId: string): Promise<Kb | "none"> {
  return (await routeKbTraced(question, intents, wsId)).kb;
}
