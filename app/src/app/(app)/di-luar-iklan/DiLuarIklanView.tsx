"use client";

import { useSearchParams } from "next/navigation";
import { PageHeader } from "@/components/PageHeader";
import { DataTable, Notice, Panel, PanelSkeleton, Tiles, TrendChart, buildTrendPoints, type Column } from "@/components/ui";
import { compactDates } from "@/domain/data-status";
import { fmtDate, num, parseMoney, rp } from "@/domain/format";
import type { OutsideAdsDay, OutsideAdsResponse } from "@/types/api";
import { useApi } from "@/features/api";
import { ExportButton } from "@/features/ExportButton";
import { PeriodFilter } from "@/features/PeriodFilter";
import { qs, readPeriod } from "@/features/period";
import { LoadError, MetaBanner, UNVALIDATED_NOTE } from "@/features/ui";
import styles from "../iklan/iklan.module.css";
import { PixelAuditPanel } from "./PixelAuditPanel";

const OVER = "Meta mengklaim lebih dari uang masuk";
const MISSING = { pending: "Tertunda", unavailable: "Belum tersedia" } as const;
const money = (v: string | null): string | null => (v === null ? null : rp(Number(v)));
const cell = (d: OutsideAdsDay, v: string | null) => (d.state === "complete" ? money(v) : MISSING[d.state]);

const columns: Column<OutsideAdsDay>[] = [
  {
    key: "date",
    header: "Tanggal",
    width: "1.3fr",
    widths: { 767: "1fr" },
    cell: (d) => (
      <>
        <b>{fmtDate(`${d.date}T12:00:00+07:00`)}</b>
        {d.over ? <small>⚠️ {OVER}</small> : null}
      </>
    ),
  },
  { key: "revenue", header: "Omzet lunas", width: "1fr", hideBelow: 767, cell: (d) => rp(Number(d.revenue)) },
  { key: "claim", header: "Menurut Meta", width: "1fr", hideBelow: 767, cell: (d) => cell(d, d.ad_purchase_value) },
  { key: "rest", header: "Sisa", width: "1fr", widths: { 767: "44%" }, cell: (d) => <b>{cell(d, d.rest)}</b> },
];

export function DiLuarIklanView({ canCheckPixel }: { canCheckPixel: boolean }) {
  const sp = useSearchParams();
  const { from, to } = readPeriod(sp);
  const { data, error, reload } = useApi<OutsideAdsResponse>(`/api/v1/ads/outside${qs({ from, to })}`, { revalidateOn: ["ad", "source", "order", "payment"] });
  const t = data?.totals;
  const counted = t ? `Dari ${num(t.days_counted)} dari ${num(t.days_total)} hari yang datanya lengkap` : "";
  const over = data?.days.filter((d) => d.over).map((d) => d.date) ?? [];

  return (
    <>
      <MetaBanner meta={data?.sources.meta} />
      <PageHeader
        title="Di luar iklan"
        sub="Omzet lunas Scalev − nilai pembelian menurut Meta, per hari WIB"
        actions={
          <>
            <PeriodFilter />
            <ExportButton kind="outside" filters={{ from, to }} />
          </>
        }
      />
      {error ? (
        <LoadError error={error} onRetry={reload} what="omzet di luar iklan" />
      ) : !data || !t ? (
        <>
          <PanelSkeleton height={132} label="Memuat ringkasan" />
          <div style={{ height: "var(--gap)" }} />
          <PanelSkeleton height={420} label="Memuat data harian" />
        </>
      ) : (
        <>
          <Tiles
            label="Ringkasan di luar iklan"
            className={styles.tiles}
            items={[
              { label: "Omzet lunas", value: money(t.revenue), note: counted },
              { label: "Klaim Meta", value: money(t.ad_purchase_value), note: "Nilai pembelian menurut Meta (atribusi)" },
              { label: "Sisa omzet organik & lainnya", value: money(t.rest), note: "Omzet lunas − klaim Meta" },
              { label: "Hari klaim berlebih", value: num(t.days_over), note: OVER },
            ]}
          />
          {data.purchase_value_status === "unvalidated" ? <Notice tone="amber" className={styles.panel}>{UNVALIDATED_NOTE}</Notice> : null}
          {over.length > 0 ? <Notice tone="amber" className={styles.panel}>{`⚠️ ${OVER} pada ${compactDates(over)}. Sisa ditampilkan negatif, tidak dipotong ke nol.`}</Notice> : null}
          <Panel title="Tren sisa omzet harian" pad className={styles.panel} aria-label="Tren sisa omzet harian">
            <TrendChart
              className={styles.chartRoom}
              points={buildTrendPoints(
                [...data.previous_days, ...data.days].map((d) => ({ date: d.date, value: parseMoney(d.rest) })),
                from,
                to,
                (date) => (data.days.some((d) => d.date === date && d.state === "pending") ? { status: "partial", reason: "Data Meta tertunda" } : undefined),
              )}
              format="money"
              metricLabel="sisa omzet organik dan lainnya"
            />
          </Panel>
          <Panel title="Per hari" className={styles.panel}>
            <DataTable caption="Sisa omzet per hari" tall columns={columns} rows={[...data.days].reverse()} getKey={(d) => d.date} />
          </Panel>
          <PixelAuditPanel audit={data.pixel_audit} canCheck={canCheckPixel} onChecked={reload} className={styles.panel} />
          <Notice>
            Omzet lunas adalah nilai barang setelah diskon; biaya pembayaran yang ditanggung pembeli tidak dihitung. Sisa bukan angka organik murni: di dalamnya ada WhatsApp, penjualan berulang, iklan platform lain dan pembelian yang tidak terlacak Meta. Meta juga bisa mencatat
            pembelian pada tanggal iklan dilihat, bukan tanggal bayar, jadi baca total periode, bukan satu hari.
          </Notice>
        </>
      )}
    </>
  );
}
