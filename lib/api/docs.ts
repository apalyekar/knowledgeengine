import { z } from "zod";
import { API_DOCS_COPY, API_ENDPOINT_COPY } from "@/lib/copy/api";
import { AnswerBody, ErrorResponse, FullAnswer, MemberAnswer, SearchBody, SearchResponse, TraceResponse, UnitResponse } from "./schemas";

/**
 * The endpoint reference for the API screen (spec 8.10), generated from the same Zod schemas the routes use.
 * Zod 4's built in z.toJSONSchema is used; the zod-to-json-schema package named in the plan targets Zod 3 and
 * was removed (decision log). Code samples live here, outside the copy folders, because they are code, not copy.
 */

export type JsonSchema = Record<string, unknown>;
export type EndpointDoc = {
  id: keyof typeof API_ENDPOINT_COPY;
  method: "GET" | "POST";
  path: string;
  title: string;
  description: string;
  auth: string;
  request: JsonSchema | null;
  responses: { label: string; schema: JsonSchema }[];
  sample: string;
};

function jsonSchema(schema: z.ZodType, io: "input" | "output"): JsonSchema {
  const out = z.toJSONSchema(schema, { io, unrepresentable: "any", target: "draft-2020-12" }) as JsonSchema;
  delete out.$schema;
  return out;
}

const curl = (base: string, method: "GET" | "POST", path: string, body?: unknown) =>
  [
    `curl -X ${method} "${base}${path}"`,
    `  -H "Authorization: Bearer $ANSWER_ENGINE_KEY"`,
    ...(body === undefined ? [] : [`  -H "Content-Type: application/json"`, `  -d '${JSON.stringify(body)}'`]),
  ].join(" \\\n");

/** Every endpoint, with its schemas as JSON Schema and a curl example against `base` (for example https://host/api/v1). */
export function endpointDocs(base: string): EndpointDoc[] {
  const answerResponses = [
    { label: API_DOCS_COPY.responseFor(API_DOCS_COPY.audiences.full), schema: jsonSchema(FullAnswer, "output") },
    { label: API_DOCS_COPY.responseFor(API_DOCS_COPY.audiences.member), schema: jsonSchema(MemberAnswer, "output") },
  ];
  const question = { question: "How much will my prescription cost?", language: "auto", options: { includeScripts: true } };
  return [
    {
      id: "answer",
      method: "POST",
      path: "/answer",
      ...API_ENDPOINT_COPY.answer,
      auth: API_DOCS_COPY.authAny,
      request: jsonSchema(AnswerBody, "input"),
      responses: answerResponses,
      sample: curl(base, "POST", "/answer", question),
    },
    {
      id: "kbAnswer",
      method: "POST",
      path: "/kb/{kb}/answer",
      ...API_ENDPOINT_COPY.kbAnswer,
      auth: API_DOCS_COPY.authAny,
      request: jsonSchema(AnswerBody, "input"),
      responses: answerResponses,
      sample: curl(base, "POST", "/kb/pharmacy/answer", { question: question.question }),
    },
    {
      id: "kbSearch",
      method: "POST",
      path: "/kb/{kb}/search",
      ...API_ENDPOINT_COPY.kbSearch,
      auth: API_DOCS_COPY.authAny,
      request: jsonSchema(SearchBody, "input"),
      responses: [{ label: API_DOCS_COPY.response, schema: jsonSchema(SearchResponse, "output") }],
      sample: curl(base, "POST", "/kb/pharmacy/search", { question: "How do I refill a prescription?", limit: 5 }),
    },
    {
      id: "unit",
      method: "GET",
      path: "/units/{unitId}",
      ...API_ENDPOINT_COPY.unit,
      auth: API_DOCS_COPY.authAny,
      request: null,
      responses: [{ label: API_DOCS_COPY.response, schema: jsonSchema(UnitResponse, "output") }],
      sample: curl(base, "GET", "/units/u_rx-pricing_v1_1_en"),
    },
    {
      id: "trace",
      method: "GET",
      path: "/traces/{traceId}",
      ...API_ENDPOINT_COPY.trace,
      auth: API_DOCS_COPY.authAdmin,
      request: null,
      responses: [{ label: API_DOCS_COPY.response, schema: jsonSchema(TraceResponse, "output") }],
      sample: curl(base, "GET", "/traces/tr_0123456789abcdef01234567"),
    },
  ];
}

export const errorSchema = (): JsonSchema => jsonSchema(ErrorResponse, "output");
