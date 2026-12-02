"use client";

import { useId, useState, type FormEvent } from "react";
import { Send } from "lucide-react";
import { ICON_INLINE } from "@/components/shell/icons";
import { Notice } from "@/components/studio/Notice";
import { Field, describedBy, inputClass, selectClass, textareaClass } from "@/components/studio/fields";
import { Button } from "@/components/ui/button";
import { API_KEYS_COPY, TRY_IT_COPY as C } from "@/lib/copy/api";
import { KB_LABELS } from "@/lib/copy/studio";

type EndpointId = "answer" | "kbAnswer" | "kbSearch" | "unit" | "trace";
type Channel = "advocate" | "member" | "external";
type Kb = "pharmacy" | "member_services";
type Result = { status: number; retryAfter: string | null; body: string };

const ENDPOINTS: { id: EndpointId; method: "GET" | "POST"; label: string }[] = [
  { id: "answer", method: "POST", label: "POST /answer" },
  { id: "kbAnswer", method: "POST", label: "POST /kb/{kb}/answer" },
  { id: "kbSearch", method: "POST", label: "POST /kb/{kb}/search" },
  { id: "unit", method: "GET", label: "GET /units/{unitId}" },
  { id: "trace", method: "GET", label: "GET /traces/{traceId}" },
];

/** The key id inside a pasted key, matching the key format in lib/api/keys.ts. */
const keyIdOf = (key: string) => /^aek_([a-f0-9]{16})_[a-f0-9]{64}$/.exec(key.trim())?.[1] ?? null;

const needsQuestion = (e: EndpointId) => e === "answer" || e === "kbAnswer" || e === "kbSearch";
const needsKb = (e: EndpointId) => e === "kbAnswer" || e === "kbSearch";

/**
 * Spec 7.14 Try it: sends a real request to /api/v1 in the visitor's own workspace, with the session (any
 * channel for the Platform Admin) or with a pasted key. The key is kept in component state only, and only an
 * active key of this workspace is sent, so the form never calls another workspace.
 */
export function TryIt({ activeKeyIds }: { activeKeyIds: readonly string[] }) {
  const id = useId();
  const [endpoint, setEndpoint] = useState<EndpointId>("answer");
  const [auth, setAuth] = useState<"session" | "key">("session");
  const [key, setKey] = useState("");
  const [channel, setChannel] = useState<Channel>("advocate");
  const [kb, setKb] = useState<Kb>("pharmacy");
  const [question, setQuestion] = useState("");
  const [resourceId, setResourceId] = useState("");
  // An error belongs to the field it is about, so it is announced with that field.
  const [error, setError] = useState<{ field: "key" | "question" | "resource"; text: string } | null>(null);
  const [networkError, setNetworkError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);

  const method = ENDPOINTS.find((e) => e.id === endpoint)!.method;
  const f = (name: string) => `${id}-${name}`;
  const errorFor = (field: "key" | "question" | "resource") => (error?.field === field ? error.text : null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNetworkError(false);
    const fail = (field: "key" | "question" | "resource", text: string) => {
      setError({ field, text });
      document.getElementById(f(field))?.focus();
    };
    if (auth === "key" && !key.trim()) return fail("key", C.keyRequired);
    if (auth === "key") {
      const keyId = keyIdOf(key);
      if (!keyId || !activeKeyIds.includes(keyId)) return fail("key", C.keyNotInWorkspace);
    }
    if (needsQuestion(endpoint) && !question.trim()) return fail("question", C.questionRequired);
    if (!needsQuestion(endpoint) && !resourceId.trim()) return fail("resource", C.idRequired);

    const path =
      endpoint === "answer"
        ? "/answer"
        : endpoint === "kbAnswer"
          ? `/kb/${kb}/answer`
          : endpoint === "kbSearch"
            ? `/kb/${kb}/search`
            : endpoint === "unit"
              ? `/units/${encodeURIComponent(resourceId.trim())}`
              : `/traces/${encodeURIComponent(resourceId.trim())}`;
    const headers: Record<string, string> = {};
    if (auth === "key") headers.authorization = `Bearer ${key.trim()}`;
    let body: string | undefined;
    if (method === "POST") {
      headers["content-type"] = "application/json";
      const payload: Record<string, unknown> = { question };
      if (auth === "session" && endpoint !== "kbSearch") payload.channel = channel;
      body = JSON.stringify(payload);
    }

    setBusy(true);
    try {
      const res = await fetch(`/api/v1${path}`, { method, headers, body, credentials: auth === "session" ? "same-origin" : "omit" });
      const text = await res.text();
      let pretty = text;
      try {
        pretty = JSON.stringify(JSON.parse(text), null, 2);
      } catch {
        // Not JSON: show the text as it came.
      }
      setResult({ status: res.status, retryAfter: res.headers.get("Retry-After"), body: pretty });
    } catch {
      setResult(null);
      setNetworkError(true);
    } finally {
      setBusy(false);
    }
  }


  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        <Field id={f("endpoint")} label={C.endpointLabel}>
          <select id={f("endpoint")} className={`${selectClass} font-mono`} value={endpoint} onChange={(e) => setEndpoint(e.target.value as EndpointId)}>
            {ENDPOINTS.map((e) => (
              <option key={e.id} value={e.id}>
                {e.label}
              </option>
            ))}
          </select>
        </Field>

        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1.5 text-body font-semibold text-ink">{C.authLabel}</legend>
          {(["session", "key"] as const).map((value) => (
            <label key={value} className="flex items-center gap-2 text-body text-ink">
              <input
                type="radio"
                name={f("auth")}
                value={value}
                checked={auth === value}
                onChange={() => setAuth(value)}
                className="size-4 accent-brand-700"
              />
              {value === "session" ? C.authSession : C.authKey}
            </label>
          ))}
        </fieldset>

        {auth === "key" ? (
          <Field id={f("key")} label={C.keyLabel} help={C.keyHelp} error={errorFor("key")}>
            <input
              id={f("key")}
              type="password"
              autoComplete="off"
              spellCheck={false}
              className={`${inputClass} font-mono`}
              value={key}
              onChange={(e) => setKey(e.target.value)}
              aria-invalid={errorFor("key") ? true : undefined}
              aria-describedby={describedBy(f("key"), { help: true, error: !!errorFor("key") })}
            />
          </Field>
        ) : needsQuestion(endpoint) && endpoint !== "kbSearch" ? (
          <Field id={f("channel")} label={C.channelLabel} help={C.channelHelp}>
            <select
              id={f("channel")}
              className={selectClass}
              value={channel}
              onChange={(e) => setChannel(e.target.value as Channel)}
              aria-describedby={describedBy(f("channel"), { help: true })}
            >
              {(["advocate", "member", "external"] as const).map((c) => (
                <option key={c} value={c}>
                  {API_KEYS_COPY.channels[c]}
                </option>
              ))}
            </select>
          </Field>
        ) : null}

        {needsKb(endpoint) ? (
          <Field id={f("kb")} label={C.kbLabel}>
            <select id={f("kb")} className={selectClass} value={kb} onChange={(e) => setKb(e.target.value as Kb)}>
              {(["pharmacy", "member_services"] as const).map((k) => (
                <option key={k} value={k}>
                  {KB_LABELS[k]}
                </option>
              ))}
            </select>
          </Field>
        ) : null}

        {needsQuestion(endpoint) ? (
          <Field id={f("question")} label={C.questionLabel} error={errorFor("question")}>
            <textarea
              id={f("question")}
              className={textareaClass}
              value={question}
              placeholder={C.questionPlaceholder}
              maxLength={4096}
              onChange={(e) => setQuestion(e.target.value)}
              aria-invalid={errorFor("question") ? true : undefined}
              aria-describedby={describedBy(f("question"), { error: !!errorFor("question") })}
            />
          </Field>
        ) : (
          <Field id={f("resource")} label={endpoint === "unit" ? C.unitLabel : C.traceLabel} error={errorFor("resource")}>
            <input
              id={f("resource")}
              className={`${inputClass} font-mono`}
              value={resourceId}
              spellCheck={false}
              autoComplete="off"
              placeholder={endpoint === "unit" ? C.unitPlaceholder : C.tracePlaceholder}
              onChange={(e) => setResourceId(e.target.value)}
              aria-invalid={errorFor("resource") ? true : undefined}
              aria-describedby={describedBy(f("resource"), { error: !!errorFor("resource") })}
            />
          </Field>
        )}

        {networkError ? <Notice tone="danger">{C.network}</Notice> : null}
        <div>
          <Button type="submit" disabled={busy}>
            <Send {...ICON_INLINE} />
            {busy ? C.sending : C.send}
          </Button>
        </div>
      </form>

      <section aria-labelledby={f("response")} aria-busy={busy} className="flex min-w-0 flex-col gap-2">
        <h3 id={f("response")} className="text-body font-semibold text-ink">
          {C.responseTitle}
        </h3>
        {/* Screen readers hear a short status, not the whole JSON body. */}
        <p role="status" className="sr-only">
          {result ? C.statusAnnouncement(result.status) : ""}
        </p>
        {result ? (
          <>
            <p className="text-dense text-ink-secondary" data-testid="try-status">
              <span className="font-mono font-semibold text-ink">{C.status(result.status)}</span>
              {result.retryAfter ? <span> {C.retryAfter(result.retryAfter)}</span> : null}
            </p>
            <pre
              tabIndex={0}
              data-testid="try-response"
              className="max-h-[32rem] overflow-auto rounded-md border border-line bg-canvas p-3 font-mono text-caption text-ink [overflow-wrap:anywhere] whitespace-pre-wrap"
            >
              {result.body}
            </pre>
          </>
        ) : (
          <p className="text-body text-ink-secondary">{C.empty}</p>
        )}
      </section>
    </div>
  );
}
