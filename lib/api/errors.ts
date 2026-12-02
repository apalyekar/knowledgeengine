import { NextResponse } from "next/server";
import type { z } from "zod";
import { UpstreamError } from "@/lib/ai/errors";
import { HttpError } from "@/lib/auth/guard";
import { ANSWER_COPY } from "@/lib/copy/answer";
import { API_ERRORS } from "@/lib/copy/api";
import { CHANNEL_COPY } from "@/lib/copy/channels";
import { AiCapError } from "@/lib/workspace/usage";
import type { ErrorCode } from "./schemas";

/** Seconds a client should wait after an upstream failure before retrying (spec 7.14, 503). */
export const UPSTREAM_RETRY_AFTER_SEC = 30;

/** An HttpError with an explicit machine readable code and extra headers, such as Retry-After. */
export class ApiError extends HttpError {
  constructor(
    status: number,
    message: string,
    readonly code: ErrorCode,
    readonly headers: Record<string, string> = {},
  ) {
    super(status, message);
    this.name = "ApiError";
  }
}

const CODE_BY_STATUS: Record<number, ErrorCode> = {
  400: "invalid_request",
  401: "unauthorized",
  403: "forbidden",
  404: "not_found",
  413: "payload_too_large",
  429: "rate_limited",
  503: "upstream_unavailable",
};

const BASE_HEADERS = { "Cache-Control": "no-store" };

export function apiJson(body: unknown, status = 200, headers: Record<string, string> = {}): NextResponse {
  return NextResponse.json(body, { status, headers: { ...BASE_HEADERS, ...headers } });
}

export function apiErrorResponse(status: number, code: ErrorCode, message: string, headers: Record<string, string> = {}): NextResponse {
  const extra = status === 401 ? { "WWW-Authenticate": 'Bearer realm="answer-engine"', ...headers } : headers;
  return apiJson({ error: message, code }, status, extra);
}

/** Seconds until the daily caps reset at midnight UTC. */
export function secondsUntilUtcMidnight(now: Date = new Date()): number {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.max(1, Math.ceil((next - now.getTime()) / 1000));
}

export const rateLimited = (retryAfterSec: number) =>
  new ApiError(429, CHANNEL_COPY.rateLimited, "rate_limited", { "Retry-After": String(retryAfterSec) });

export const dailyLimit = (language: "en" | "es" = "en") =>
  new ApiError(429, ANSWER_COPY.aiCap[language], "daily_limit", { "Retry-After": String(secondsUntilUtcMidnight()) });

export const upstreamUnavailable = (language: "en" | "es" = "en") =>
  new ApiError(503, ANSWER_COPY.unavailable[language], "upstream_unavailable", { "Retry-After": String(UPSTREAM_RETRY_AFTER_SEC) });

/**
 * The first Zod issue as one plain sentence. Question issues carry their own copy ("Please type a question.");
 * any other field is named by its path.
 */
export function zodMessage(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return API_ERRORS.internal;
  const path = issue.path.map(String).join(".");
  if (!path || path === "question") return issue.message;
  return `${path}: ${issue.message}`;
}

/** Maps any thrown value to a spec 7.14 error response. Never includes answer text. */
export function toApiError(e: unknown): NextResponse {
  if (e instanceof ApiError) return apiErrorResponse(e.status, e.code, e.message, e.headers);
  if (e instanceof HttpError) return apiErrorResponse(e.status, CODE_BY_STATUS[e.status] ?? "invalid_request", e.message);
  if (e instanceof AiCapError) {
    const d = dailyLimit();
    return apiErrorResponse(d.status, d.code, d.message, d.headers);
  }
  if (e instanceof UpstreamError) {
    const u = upstreamUnavailable();
    return apiErrorResponse(u.status, u.code, u.message, u.headers);
  }
  console.error("API request failed", e instanceof Error ? e.name : "error");
  return apiErrorResponse(500, "internal", API_ERRORS.internal);
}
