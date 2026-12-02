"use client";

import { useId, useRef, useState, type Dispatch, type FormEvent, type SetStateAction } from "react";
import { Copy, KeyRound } from "lucide-react";
import { ICON_INLINE } from "@/components/shell/icons";
import { LocalTime } from "@/components/studio/LocalTime";
import { Notice } from "@/components/studio/Notice";
import { EmptyState } from "@/components/studio/Panel";
import { Field, describedBy, inputClass, selectClass } from "@/components/studio/fields";
import { DataTable, Td, Th, rowClass } from "@/components/studio/table";
import { StatusPill } from "@/components/status/StatusPill";
import { Button } from "@/components/ui/button";
import type { ApiChannel, ApiKeySummary } from "@/lib/api/keys";
import { API_KEYS_COPY as C } from "@/lib/copy/api";
import { STUDIO_COMMON } from "@/lib/copy/studio";

type Created = { id: string; secret: string; key: ApiKeySummary };

async function send(url: string, body: unknown): Promise<{ ok: true; data: unknown } | { ok: false; error: string }> {
  try {
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const data = (await res.json().catch(() => null)) as { error?: unknown } | null;
    if (res.ok) return { ok: true, data };
    return { ok: false, error: typeof data?.error === "string" ? data.error : STUDIO_COMMON.requestFailed };
  } catch {
    return { ok: false, error: STUDIO_COMMON.requestFailed };
  }
}

/**
 * Spec 7.14 key manager: create a key bound to this workspace and one channel, copy it once, revoke it. The
 * secret lives only in this component's state until the Admin selects Done.
 */
export function KeyManager({
  keys,
  setKeys,
  readOnly,
}: {
  keys: ApiKeySummary[];
  setKeys: Dispatch<SetStateAction<ApiKeySummary[]>>;
  readOnly: boolean;
}) {
  const id = useId();
  const [name, setName] = useState("");
  const [channel, setChannel] = useState<ApiChannel>("member");
  const [admin, setAdmin] = useState(false);
  const [busy, setBusy] = useState(false);
  // Only a problem with the name marks the name field invalid; anything else is shown below the form.
  const [nameError, setNameError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [created, setCreated] = useState<Created | null>(null);
  const [copied, setCopied] = useState<"yes" | "failed" | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const secretRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const statusRef = useRef<HTMLParagraphElement>(null);

  async function create(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    if (!name.trim()) {
      setNameError(C.nameRequired);
      nameRef.current?.focus();
      return;
    }
    setBusy(true);
    setNameError(null);
    setStatus(null);
    const result = await send("/api/internal/keys", { name, channel, access: admin && channel === "advocate" ? "admin" : "standard" });
    setBusy(false);
    if (!result.ok) {
      if (result.error === C.nameRequired || result.error === C.nameTooLong) {
        setNameError(result.error);
        nameRef.current?.focus();
      } else {
        setFormError(result.error);
      }
      return;
    }
    const data = result.data as Created;
    setCreated(data);
    setCopied(null);
    setKeys((k) => [data.key, ...k]);
    setName("");
    setAdmin(false);
    requestAnimationFrame(() => secretRef.current?.select());
  }

  async function copy() {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created.secret);
      setCopied("yes");
    } catch {
      setCopied("failed");
      secretRef.current?.select();
    }
  }

  async function revoke(key: ApiKeySummary) {
    setBusy(true);
    setStatus(null);
    const result = await send(`/api/internal/keys/${encodeURIComponent(key.id)}/revoke`, {});
    setBusy(false);
    setConfirming(null);
    if (!result.ok) {
      setStatus(result.error);
    } else {
      const updated = (result.data as { key: ApiKeySummary }).key;
      setKeys((list) => list.map((k) => (k.id === updated.id ? updated : k)));
      setStatus(C.revokedNotice(key.name));
    }
    // The confirm buttons are gone, so focus moves to the message that says what happened.
    requestAnimationFrame(() => statusRef.current?.focus());
  }

  function done() {
    setCreated(null);
    // The secret panel is gone: return focus to the start of the form.
    requestAnimationFrame(() => nameRef.current?.focus());
  }

  const nameId = `${id}-name`;
  const channelId = `${id}-channel`;
  const adminId = `${id}-admin`;

  return (
    <div className="flex flex-col gap-4">
      {readOnly ? (
        <Notice>{C.showcase}</Notice>
      ) : (
        <form onSubmit={create} noValidate className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,14rem)_auto] md:items-start">
          <Field id={nameId} label={C.nameLabel} help={C.nameHelp} error={nameError}>
            <input
              ref={nameRef}
              id={nameId}
              className={inputClass}
              value={name}
              maxLength={60}
              autoComplete="off"
              onChange={(e) => setName(e.target.value)}
              aria-invalid={nameError ? true : undefined}
              aria-describedby={describedBy(nameId, { help: true, error: !!nameError })}
            />
          </Field>
          <Field id={channelId} label={C.channelLabel} help={C.channelHelp}>
            <select
              id={channelId}
              className={selectClass}
              value={channel}
              onChange={(e) => setChannel(e.target.value as ApiChannel)}
              aria-describedby={describedBy(channelId, { help: true })}
            >
              {(["member", "advocate", "external"] as const).map((c) => (
                <option key={c} value={c}>
                  {C.channels[c]}
                </option>
              ))}
            </select>
          </Field>
          <div className="flex md:pt-7">
            <Button type="submit" disabled={busy}>
              <KeyRound {...ICON_INLINE} />
              {busy ? C.creating : C.create}
            </Button>
          </div>
          <div className="flex items-start gap-2 md:col-span-3">
            <input
              id={adminId}
              type="checkbox"
              className="mt-1 size-4 accent-brand-700"
              checked={admin && channel === "advocate"}
              disabled={channel !== "advocate"}
              onChange={(e) => setAdmin(e.target.checked)}
              aria-describedby={`${adminId}-help`}
            />
            <div className="flex flex-col gap-0.5">
              <label htmlFor={adminId} className="text-body font-semibold text-ink">
                {C.adminLabel}
              </label>
              <p id={`${adminId}-help`} className="text-dense text-ink-muted">
                {C.adminHelp}
              </p>
            </div>
          </div>
        </form>
      )}

      {created ? (
        <section aria-labelledby={`${id}-created`} className="flex flex-col gap-3 rounded-md bg-success-tint p-4">
          <h3 id={`${id}-created`} className="text-body font-semibold text-ink">
            {C.createdTitle}
          </h3>
          <p className="text-body text-ink-secondary">{C.createdText}</p>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <label htmlFor={`${id}-secret`} className="sr-only">
              {C.secretLabel}
            </label>
            <input
              ref={secretRef}
              id={`${id}-secret`}
              readOnly
              value={created.secret}
              data-testid="new-api-key"
              className={`${inputClass} font-mono text-dense`}
              onFocus={(e) => e.currentTarget.select()}
            />
            <div className="flex gap-2">
              <Button type="button" variant="secondary" onClick={copy}>
                <Copy {...ICON_INLINE} />
                {copied === "yes" ? C.copied : C.copy}
              </Button>
              <Button type="button" variant="ghost" onClick={done}>
                {C.done}
              </Button>
            </div>
          </div>
          <p role="status" className="text-dense text-ink-secondary">
            {copied === "yes" ? C.copied : copied === "failed" ? C.copyFailed : ""}
          </p>
        </section>
      ) : null}

      {formError ? <Notice tone="danger">{formError}</Notice> : null}

      <p ref={statusRef} tabIndex={-1} role="status" className="rounded-sm text-body text-ink-secondary empty:hidden focus-visible:outline-2 focus-visible:outline-brand-700">
        {status}
      </p>

      {keys.length === 0 ? (
        <EmptyState text={C.empty} />
      ) : (
        <DataTable label={C.tableLabel}>
          <thead>
            <tr>
              <Th>{C.columns.name}</Th>
              <Th>{C.columns.key}</Th>
              <Th>{C.columns.channel}</Th>
              <Th>{C.columns.access}</Th>
              <Th>{C.columns.created}</Th>
              <Th>{C.columns.status}</Th>
              {readOnly ? null : <Th align="right">{C.columns.actions}</Th>}
            </tr>
          </thead>
          <tbody>
            {keys.map((k) => (
              <tr key={k.id} className={rowClass} data-testid="api-key-row">
                <Td className="font-semibold [overflow-wrap:anywhere]">{k.name}</Td>
                <Td className="font-mono text-caption text-ink-secondary">{k.prefix}</Td>
                <Td>{C.channels[k.channel]}</Td>
                <Td className="text-ink-secondary">{C.access[k.access]}</Td>
                <Td className="text-ink-secondary">
                  <LocalTime iso={k.createdAt} />
                </Td>
                <Td>
                  <StatusPill tone={k.revoked ? "draft" : "success"} label={k.revoked ? C.revoked : C.active} />
                </Td>
                {readOnly ? null : (
                  <Td align="right">
                    {k.revoked ? null : confirming === k.id ? (
                      <div role="group" aria-label={C.confirmRevoke(k.name)} className="flex flex-wrap items-center justify-end gap-2">
                        <span className="text-dense text-ink-secondary">{C.confirmRevoke(k.name)}</span>
                        <Button size="sm" variant="destructive" disabled={busy} onClick={() => revoke(k)}>
                          {busy ? C.revoking : C.confirm}
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setConfirming(null)}>
                          {C.cancel}
                        </Button>
                      </div>
                    ) : (
                      <Button size="sm" variant="secondary" onClick={() => setConfirming(k.id)} aria-label={`${C.revoke} ${k.name}`}>
                        {C.revoke}
                      </Button>
                    )}
                  </Td>
                )}
              </tr>
            ))}
          </tbody>
        </DataTable>
      )}
    </div>
  );
}
