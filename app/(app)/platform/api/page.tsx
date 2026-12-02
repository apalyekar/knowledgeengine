import type { Metadata } from "next";
import { headers } from "next/headers";
import { Suspense } from "react";
import { ApiTools } from "@/components/api/ApiTools";
import { EndpointReference } from "@/components/api/EndpointReference";
import { PageHeader } from "@/components/shell/PageHeader";
import { Notice } from "@/components/studio/Notice";
import { Panel, PanelSkeleton } from "@/components/studio/Panel";
import { DataTable, Td, Th, rowClass } from "@/components/studio/table";
import { endpointDocs } from "@/lib/api/docs";
import { listKeys } from "@/lib/api/keys";
import { requirePageAccess } from "@/lib/auth/page";
import { API_DOCS_COPY } from "@/lib/copy/api";
import { NAV } from "@/lib/copy/shell";
import { getCurrentWorkspace } from "@/lib/workspace/current";

export const metadata: Metadata = { title: API_DOCS_COPY.title };

/** The public base address as the visitor reached it, for the examples. */
async function baseUrl(): Promise<string> {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  return `${proto}://${host}/api/v1`;
}

async function ApiScreen() {
  // Spec 6.1: managing keys is a Platform Admin action. The proxy also sends other roles to their home.
  await requirePageAccess(["manageKeys"]);
  const { wsId, showcase } = await getCurrentWorkspace();
  const [keys, base] = await Promise.all([listKeys(wsId), baseUrl()]);
  const docs = endpointDocs(base);
  return (
    <div className="flex flex-col gap-6">
      {showcase ? <Notice>{API_DOCS_COPY.showcaseNote}</Notice> : null}

      <Panel title={API_DOCS_COPY.overviewTitle} id="api-overview">
        <ul className="flex list-disc flex-col gap-2 pl-5 text-body text-ink">
          {API_DOCS_COPY.overview.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        <p className="mt-4 text-dense text-ink-secondary">
          <span className="font-semibold text-ink">{API_DOCS_COPY.baseUrlLabel}: </span>
          <code className="font-mono [overflow-wrap:anywhere]">{base}</code>
        </p>
      </Panel>

      <ApiTools initialKeys={keys} readOnly={showcase} />

      <Panel title={API_DOCS_COPY.referenceTitle} id="api-reference">
        <p className="mb-4 text-body text-ink-secondary">{API_DOCS_COPY.referenceDescription}</p>
        <EndpointReference docs={docs} />
      </Panel>

      <Panel title={API_DOCS_COPY.errorsTitle} id="api-errors">
        <p className="mb-4 text-body text-ink-secondary">{API_DOCS_COPY.errorsDescription}</p>
        <DataTable label={API_DOCS_COPY.errorsTitle}>
          <thead>
            <tr>
              <Th align="right">{API_DOCS_COPY.errorColumns.status}</Th>
              <Th>{API_DOCS_COPY.errorColumns.code}</Th>
              <Th>{API_DOCS_COPY.errorColumns.meaning}</Th>
            </tr>
          </thead>
          <tbody>
            {API_DOCS_COPY.errors.map((e) => (
              <tr key={e.code} className={rowClass}>
                <Td align="right">{e.status}</Td>
                <Td className="font-mono text-caption">{e.code}</Td>
                <Td className="text-ink-secondary">{e.meaning}</Td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      </Panel>

      <Panel title={API_DOCS_COPY.limitsTitle} id="api-limits">
        <ul className="flex list-disc flex-col gap-2 pl-5 text-body text-ink">
          {API_DOCS_COPY.limits.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </Panel>
    </div>
  );
}

/** Spec 7.14 and 8.10: API reference generated from the Zod schemas, a Try it form and the key manager. */
export default function ApiPage() {
  return (
    <>
      <PageHeader
        title={API_DOCS_COPY.title}
        description={API_DOCS_COPY.description}
        breadcrumb={[{ label: NAV.groups.platform }, { label: NAV.items.api }]}
      />
      <Suspense fallback={<PanelSkeleton rows={3} />}>
        <ApiScreen />
      </Suspense>
    </>
  );
}
