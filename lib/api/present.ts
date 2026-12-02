import type { AnswerResponse } from "@/lib/answer/answer";
import { toMemberAnswer } from "@/lib/answer/channelView";
import type { ApiChannel } from "./keys";
import type { FullAnswer, MemberAnswer } from "./schemas";

/**
 * The spec 7.14 response for advocate and external keys: every engine field except the internal `error` marker,
 * which the route turns into a status code instead.
 */
export function toFullAnswer(r: AnswerResponse): FullAnswer {
  const out: FullAnswer = {
    traceId: r.traceId,
    kb: r.kb,
    language: r.language,
    abstained: r.abstained,
    answer: r.answer,
    citations: r.citations,
    scripts: r.scripts,
    task: r.task,
    confidence: r.confidence,
    stale: r.stale,
    risk: r.risk,
    handoff: r.handoff,
  };
  if (r.abstainReason && r.abstainReason !== "ai_cap" && r.abstainReason !== "error") out.abstainReason = r.abstainReason;
  if (r.notice) out.notice = r.notice;
  return out;
}

/**
 * The response for member keys, built from the same member view the app's member chat uses (spec 7.12): the
 * answer, the approved lines to show word for word and the primary source. A handoff or urgent safety reply is
 * the approved script text as `answer`, citing the script unit. No tier codes, scores, stale flags, guided tasks,
 * task ids or sources of record.
 */
export function toMemberApiAnswer(r: AnswerResponse): MemberAnswer {
  const view = toMemberAnswer(r);
  const approvedProcess = view.kind === "urgent" || view.kind === "handoff";
  // An approved process cites its script unit on every channel (spec 7.17a, 7.12); otherwise the primary source.
  const primary = r.abstained ? [] : approvedProcess ? r.citations.filter((c) => r.scripts.some((s) => s.unitId === c.unitId)) : r.citations.slice(0, 1);
  const usageByLines = new Map(r.scripts.map((s) => [s.lines.join("\n"), s.usage]));
  const out: MemberAnswer = {
    traceId: r.traceId,
    kb: r.kb,
    language: r.language,
    abstained: r.abstained,
    answer: approvedProcess ? view.verbatim.map((lines) => lines.join("\n")).join("\n\n") : view.text,
    citations: primary.map((c) => ({ unitId: c.unitId, version: c.version, title: c.title })),
    scripts: approvedProcess
      ? []
      : view.verbatim.map((lines) => {
          const usage = usageByLines.get(lines.join("\n"));
          return usage ? { usage, lines, verbatim: true as const } : { lines, verbatim: true as const };
        }),
    task: null,
    risk: approvedProcess ? { level: view.kind === "urgent" ? "urgent" : "handoff", category: r.risk?.category ?? null } : null,
    handoff: approvedProcess && r.handoff ? { routeTo: r.handoff.routeTo, scriptUnitId: r.handoff.scriptUnitId } : null,
  };
  if (r.abstainReason && r.abstainReason !== "ai_cap" && r.abstainReason !== "error") out.abstainReason = r.abstainReason;
  if (view.notice) out.notice = view.notice;
  return out;
}

export function presentAnswer(r: AnswerResponse, channel: ApiChannel): FullAnswer | MemberAnswer {
  return channel === "member" ? toMemberApiAnswer(r) : toFullAnswer(r);
}
