import Link from "next/link";
import { StatusPill } from "@/components/status/StatusPill";
import { LocalTime } from "@/components/studio/LocalTime";
import { DataTable, Td, Th, cellLinkClass, rowClass } from "@/components/studio/table";
import { PLATFORM_COPY } from "@/lib/copy/platform";
import { RISK_CATEGORY_LABELS } from "@/lib/copy/risk";
import { channelLabel } from "@/lib/platform/labels";
import type { TraceRow } from "@/lib/platform/lists";

const C = PLATFORM_COPY.traces;

/** Admin trace list: tier codes and categories are shown, as on the full trace (spec 6.1, 8.9). */
export function TracesTable({ traces, label = C.tableLabel }: { traces: readonly TraceRow[]; label?: string }) {
  return (
    <DataTable label={label}>
      <thead>
        <tr>
          <Th>{C.columns.time}</Th>
          <Th>{C.columns.question}</Th>
          <Th>{C.columns.channel}</Th>
          <Th>{C.columns.outcome}</Th>
          <Th>{C.columns.risk}</Th>
          <Th align="right">{C.columns.latency}</Th>
        </tr>
      </thead>
      <tbody>
        {traces.map((t) => (
          <tr key={t.traceId} className={rowClass} data-testid="trace-row" data-sample={t.sample ? "true" : undefined}>
            <Td className="whitespace-nowrap text-ink-secondary">{t.createdAt ? <LocalTime iso={t.createdAt} /> : null}</Td>
            <Td className="max-w-md">
              <Link href={`/platform/traces/${encodeURIComponent(t.traceId)}`} className={cellLinkClass}>
                {t.question}
              </Link>
              {t.sample ? <StatusPill tone="info" label={C.sample} className="ml-2 align-middle" /> : null}
            </Td>
            <Td className="whitespace-nowrap">{channelLabel(t.channel)}</Td>
            <Td>
              <StatusPill tone={t.decision === "answered" ? "success" : "draft"} label={C.outcomes[t.decision]} />
            </Td>
            <Td className="whitespace-nowrap text-ink-secondary">
              {t.risk ? `${t.risk.tier}${t.risk.category ? `, ${RISK_CATEGORY_LABELS[t.risk.category] ?? t.risk.category}` : ""}` : C.noRisk}
            </Td>
            <Td align="right">{typeof t.totalMs === "number" ? C.seconds(t.totalMs) : ""}</Td>
          </tr>
        ))}
      </tbody>
    </DataTable>
  );
}
