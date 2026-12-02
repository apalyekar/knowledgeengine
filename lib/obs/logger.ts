/**
 * One structured JSON log line per answer (spec 7.16). Cloud Run sends stdout JSON to Cloud Logging, which reads
 * `severity` and `message`. The line never carries the question, the answer text or anything personal: only
 * ids, decisions, scores, timings and token counts.
 */
export type AnswerLogLine = {
  traceId: string;
  workspaceId: string;
  channel: string;
  kb: string;
  abstained: boolean;
  reason: string | null;
  /** Cited and rendered units as `unitId@version`. */
  unitIds: string[];
  scores: Record<string, number>;
  /** Milliseconds per step name; a repeated name keeps the sum. */
  latencyMs: Record<string, number>;
  tokensIn: number;
  tokensOut: number;
  /** Estimated cost of model generation only (tokens at list price). Other services are not included. */
  estCostUsd: number;
};

/** Where log lines go. Tests replace it to read the line back. */
let sink: (line: string) => void = (line) => console.log(line);

export function setLogSink(fn: ((line: string) => void) | undefined): void {
  sink = fn ?? ((line) => console.log(line));
}

export function logAnswer(line: AnswerLogLine, severity: "INFO" | "WARNING" | "ERROR" = "INFO"): void {
  try {
    sink(JSON.stringify({ severity, message: "answer", ...line }));
  } catch {
    // Logging must never break an answer.
  }
}
