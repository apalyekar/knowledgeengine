import type { EndpointDoc, JsonSchema } from "@/lib/api/docs";
import { API_DOCS_COPY as C } from "@/lib/copy/api";

const preClass =
  "max-h-96 overflow-auto rounded-md border border-line bg-canvas p-3 font-mono text-caption text-ink whitespace-pre";

function SchemaBlock({ label, schema }: { label: string; schema: JsonSchema }) {
  return (
    <details className="group rounded-md border border-line">
      <summary className="cursor-pointer rounded-md px-3 py-2 text-body font-semibold text-ink hover:bg-hover focus-visible:outline-2 focus-visible:outline-brand-700">
        {label}
      </summary>
      <div className="border-t border-line p-3">
        <pre tabIndex={0} className={preClass}>
          {JSON.stringify(schema, null, 2)}
        </pre>
      </div>
    </details>
  );
}

/** One section per endpoint: method, path, purpose, access, request and response schemas, and a curl example. */
export function EndpointReference({ docs }: { docs: EndpointDoc[] }) {
  return (
    <div className="flex flex-col gap-6">
      {docs.map((d) => (
        <section key={d.id} aria-labelledby={`endpoint-${d.id}`} className="flex flex-col gap-3 border-b border-line pb-6 last:border-b-0 last:pb-0">
          <div className="flex flex-col gap-1">
            <h3 id={`endpoint-${d.id}`} className="flex flex-wrap items-center gap-2 text-lead font-semibold text-ink">
              <span className="rounded-sm bg-brand-50 px-1.5 py-0.5 font-mono text-caption font-semibold text-brand-800">{d.method}</span>
              <span className="font-mono text-body [overflow-wrap:anywhere]">{d.path}</span>
            </h3>
            <p className="text-body font-semibold text-ink">{d.title}</p>
            <p className="text-body text-ink-secondary">{d.description}</p>
            <p className="text-dense text-ink-secondary">
              <span className="font-semibold text-ink">{C.auth}: </span>
              {d.auth}
            </p>
          </div>
          {d.request ? <SchemaBlock label={C.request} schema={d.request} /> : <p className="text-dense text-ink-muted">{C.noBody}</p>}
          {d.responses.map((r) => (
            <SchemaBlock key={r.label} label={r.label} schema={r.schema} />
          ))}
          <div className="flex flex-col gap-1.5">
            <p className="text-dense font-semibold text-ink">{C.sample}</p>
            <pre tabIndex={0} className={preClass}>
              {d.sample}
            </pre>
          </div>
        </section>
      ))}
    </div>
  );
}
