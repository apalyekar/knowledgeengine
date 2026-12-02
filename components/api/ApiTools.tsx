"use client";

import { useState } from "react";
import { Panel } from "@/components/studio/Panel";
import type { ApiKeySummary } from "@/lib/api/keys";
import { API_KEYS_COPY, TRY_IT_COPY } from "@/lib/copy/api";
import { KeyManager } from "./KeyManager";
import { TryIt } from "./TryIt";

/**
 * The key manager and the Try it form share one key list, so a key created or revoked on this page is at once
 * accepted or refused by Try it, which only sends active keys of this workspace.
 */
export function ApiTools({ initialKeys, readOnly }: { initialKeys: ApiKeySummary[]; readOnly: boolean }) {
  const [keys, setKeys] = useState(initialKeys);
  const activeKeyIds = keys.filter((k) => !k.revoked).map((k) => k.id);
  return (
    <>
      <Panel title={API_KEYS_COPY.title} id="api-keys">
        <p className="mb-4 text-body text-ink-secondary">{API_KEYS_COPY.description}</p>
        <KeyManager keys={keys} setKeys={setKeys} readOnly={readOnly} />
      </Panel>

      <Panel title={TRY_IT_COPY.title} id="api-try">
        <p className="mb-4 text-body text-ink-secondary">{TRY_IT_COPY.description}</p>
        <TryIt activeKeyIds={activeKeyIds} />
      </Panel>
    </>
  );
}
