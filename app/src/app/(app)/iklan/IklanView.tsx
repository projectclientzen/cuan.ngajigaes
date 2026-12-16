"use client";

import { useSearchParams } from "next/navigation";
import { PageHeader } from "@/components/PageHeader";
import { DataTable, EvaluationBadge, Notice, Panel, PanelSkeleton, StatusBadge, Tiles, type Column } from "@/components/ui";
import { fmtTime, mult, num, pct, rp } from "@/domain/format";
import type { AdInsightRow, AdsInsightsResponse } from "@/types/api";
import { useApi } from "@/features/api";
import { DEFAULT_FROM, DEFAULT_TO } from "@/features/constants";
import { ExportButton } from "@/features/ExportButton";
import { PeriodFilter } from "@/features/PeriodFilter";
import { qs, readPeriod } from "@/features/period";
import { LoadError, MetaBanner } from "@/features/ui";
import styles from "./iklan.module.css";

const columns: Column<AdInsightRow>[] = [
  {
    key: "name",
    header: "Nama iklan",
    width: "1.45fr",
    widths: { 767: "1fr" },
    cell: (r) => (
      <>
        <b>{r.name}</b>
        <small>{r.campaign}</small>
      </>
    ),
  },
  { key: "spend", header: "Belanja", width: "1fr", widths: { 767: "26%" }, cell: (r) => rp(Number(r.spend)) },
  { key: "ctr", header: "CTR", width: ".7fr", hideBelow: 767, cell: (r) => (r.ctr === null ? "—" : pct(r.ctr, 2)) },
  { key: "paid", header: "Paid", width: ".45fr", hideBelow: 767, cell: (r) => num(r.paid_orders) },
  { key: "cpa", header: "CPA paid", width: ".85fr", hideBelow: 767, cell: (r) => (r.cpa === null ? "—" : rp(Number(r.cpa))) },
  { key: "roas", header: "ROAS", width: ".65fr", widths: { 767: "19%" }, cell: (r) => <b>{r.roas === null ? "—" : mult(r.roas)}</b> },
  { key: "status", header: "Status", width: ".9fr", hideBelow: 767, cell: (r) => <EvaluationBadge evaluation={r.evaluation} /> },
];

export function IklanView() {
  const sp = useSearchParams();
  const { from, to } = readPeriod(sp);
  const { data, error, reload } = useApi<AdsInsightsResponse>(`/api/v1/ads/insights${qs({ from, to })}`, { revalidateOn: ["ad", "decision", "source", "order", "payment"] });
  const custom = from !== DEFAULT_FROM || to !== DEFAULT_TO;
  const meta = data?.sources.meta;
  const stale = meta?.status === "stale";

  return (
    <>
      <MetaBanner meta={meta} />
      <PageHeader
        title="Performa iklan"
        sub="Meta Ads × Scalev · Data per iklan, waktu akun WIB"
        actions={
          <>
            <PeriodFilter />
            <ExportButton kind="ads" filters={{ from, to }} />
          </>
        }
      />
      {error ? (
        <LoadError error={error} onRetry={reload} what="performa iklan" />
      ) : !data ? (
        <>
          <PanelSkeleton height={132} label="Memuat ringkasan iklan" />
          <div style={{ height: "var(--gap)" }} />
          <PanelSkeleton height={420} label="Memuat tabel iklan" />
        </>
      ) : (
        <>
          <Tiles
            label="Ringkasan iklan"
            className={styles.tiles}
            items={[
              { label: "Belanja Meta", value: rp(Number(data.summary.spend)), note: "Termasuk iklan tanpa order" },
              { label: "Order teratribusi", value: num(data.summary.paid_orders_attributed), note: `${num(data.unattributed_orders)} tanpa atribusi iklan` },
              { label: "CPA paid", value: data.summary.cpa === null ? null : rp(Number(data.summary.cpa)), note: "Biaya per order lunas" },
              { label: "ROAS internal", value: data.summary.roas === null ? null : mult(data.summary.roas), note: "Omzet teratribusi ÷ belanja" },
            ]}
          />
          <Panel
            title="Performa per iklan"
            className={styles.panel}
            action={
              stale ? (
                <StatusBadge tone="amber">Tertunda</StatusBadge>
              ) : (
                <StatusBadge tone="green">{`Meta · ${meta?.last_success_at ? fmtTime(meta.last_success_at) : "—"} WIB`}</StatusBadge>
              )
            }
          >
            <DataTable
              caption="Performa per iklan"
              tall
              chevron={false}
              columns={columns}
              rows={data.rows}
              getKey={(r) => r.id}
              getHref={(r) => `/iklan/${r.id}${custom ? qs({ from, to }) : ""}`}
            />
          </Panel>
          <Notice>
            Contoh memakai ID iklan yang sudah dipetakan. Tinjau kematangan data sebelum memutuskan budget. Klik baris untuk melihat bukti dan mencatat keputusan.
            {data.frequency_note ? ` ${data.frequency_note}` : ""}
          </Notice>
        </>
      )}
    </>
  );
}
