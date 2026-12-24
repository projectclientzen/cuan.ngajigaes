"use client";

import { useSearchParams } from "next/navigation";
import { PageHeader } from "@/components/PageHeader";
import { DataTable, EvaluationBadge, SuggestionBadge, Notice, Panel, PanelSkeleton, Row, StatusBadge, Tabs, Tiles, type Column } from "@/components/ui";
import { fmtTime, mult, num, pct, rp } from "@/domain/format";
import type { AdInsightRow, AdLevel, AdsInsightsResponse } from "@/types/api";
import { useApi } from "@/features/api";
import { defaultPeriod } from "@/domain/metrics";
import { CsvImportPanel } from "@/features/ads/CsvImport";
import { DailySpend } from "@/features/ads/DailySpend";
import { ReconciliationPanel, ReconStatusRows } from "@/features/ads/Reconciliation";
import { ExportButton } from "@/features/ExportButton";
import { PeriodFilter } from "@/features/PeriodFilter";
import { qs, readPeriod } from "@/features/period";
import { LoadError, MetaBanner, UNVALIDATED_NOTE } from "@/features/ui";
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
        {r.name_matched_orders ? (
          <small>
            <StatusBadge tone="gray">{`${num(r.name_matched_orders)} cocok nama`}</StatusBadge>
          </small>
        ) : null}
      </>
    ),
  },
  { key: "spend", header: "Belanja", width: "1fr", widths: { 767: "26%" }, cell: (r) => rp(Number(r.spend)) },
  { key: "ctr", header: "CTR", width: ".7fr", hideBelow: 767, cell: (r) => (r.ctr === null ? "—" : pct(r.ctr, 2)) },
  { key: "paid", header: "Paid", width: ".45fr", hideBelow: 767, cell: (r) => num(r.paid_orders) },
  { key: "cpa", header: "CPA paid", width: ".85fr", hideBelow: 767, cell: (r) => (r.cpa === null ? "—" : rp(Number(r.cpa))) },
  { key: "roas", header: "ROAS", width: ".65fr", widths: { 767: "19%" }, cell: (r) => <b>{r.roas === null ? "—" : mult(r.roas)}</b> },
  { key: "status", header: "Status", width: ".9fr", stackBelow: 767, cell: (r) => (r.suggestion ? <SuggestionBadge action={r.suggestion.action} /> : <EvaluationBadge evaluation={r.evaluation} />) },
];

// Hanya tampil bila data berasal dari PostgreSQL (ada status sinkron): jangkauan dan frekuensi diambil langsung per tingkat.
const extraColumns: Column<AdInsightRow>[] = [
  { key: "reach", header: "Reach", width: ".8fr", hideBelow: 900, cell: (r) => (r.reach === null || r.reach === undefined ? "—" : num(r.reach)) },
  { key: "freq", header: "Frek.", width: ".55fr", hideBelow: 900, cell: (r) => (r.frequency === null ? "—" : r.frequency.toLocaleString("id-ID", { maximumFractionDigits: 1 })) },
];

// Lapis 2: angka klaim Meta (atribusi), terpisah dari order dan omzet yang benar-benar masuk di Scalev.
const rpOrDash = (v: string | null) => (v === null ? "—" : rp(Number(v)));
const metaColumns: Column<AdInsightRow>[] = [
  columns[0]!,
  { key: "spend", header: "Belanja", width: "1fr", hideBelow: 767, cell: (r) => rp(Number(r.spend)) },
  { key: "purchases", header: "Pembelian", width: ".6fr", hideBelow: 900, cell: (r) => (r.meta.purchases === null ? "—" : num(r.meta.purchases)) },
  { key: "value", header: "Nilai pembelian", width: "1fr", hideBelow: 767, cell: (r) => rpOrDash(r.meta.purchase_value) },
  { key: "mroas", header: "ROAS Meta", width: ".7fr", widths: { 767: "24%" }, cell: (r) => <b>{r.meta.roas === null ? "—" : mult(r.meta.roas)}</b> },
  { key: "mcpa", header: "CPA Meta", width: ".8fr", hideBelow: 900, cell: (r) => rpOrDash(r.meta.cpa) },
  { key: "profit", header: "Est. profit Meta", width: "1fr", widths: { 767: "34%" }, cell: (r) => rpOrDash(r.meta.profit) },
];

const LEVELS: { value: AdLevel; label: string }[] = [
  { value: "account", label: "Akun" },
  { value: "campaign", label: "Kampanye" },
  { value: "adset", label: "Ad set" },
  { value: "ad", label: "Iklan" },
];

const REASON_LABEL: Record<string, string> = {
  META_STALE: "Sinkron lebih dari 60 menit lalu",
  META_PARTIAL: "Hasil sinkron parsial; data lengkap terakhir dipakai",
  META_ACCESS_ERROR: "Akses Meta gagal atau dicabut",
  META_NOT_SYNCED: "Belum ada sinkron lengkap",
  META_NOT_CONFIGURED: "Akun iklan belum dipasang",
  META_ACCOUNT_INCOMPARABLE: "Akun beda mata uang atau batas hari, tidak digabung",
};

export function IklanView() {
  const sp = useSearchParams();
  const { from, to } = readPeriod(sp);
  const rawLevel = sp.get("level");
  const level: AdLevel = rawLevel === "account" || rawLevel === "campaign" || rawLevel === "adset" ? rawLevel : "ad";
  const { data, error, reload } = useApi<AdsInsightsResponse>(`/api/v1/ads/insights${qs({ from, to, level: level === "ad" ? null : level })}`, { revalidateOn: ["ad", "decision", "source", "order", "payment"] });
  const def = defaultPeriod();
  const custom = from !== def.from || to !== def.to;
  const meta = data?.sources.meta;
  const stale = meta?.status === "stale" || meta?.status === "error";
  const sync = data?.sync ?? null;
  const att = data?.attribution ?? null;
  const tabHref = (l: AdLevel) => `/iklan${qs({ from: custom ? from : null, to: custom ? to : null, level: l === "ad" ? null : l })}`;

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
              { label: "Order teratribusi", value: num(data.summary.paid_orders_attributed), note: `${num(data.unattributed_orders)} tanpa atribusi iklan${att?.checkout_utm_only ? `, ${num(att.checkout_utm_only)} di antaranya ber-UTM checkout` : ""}` },
              { label: "CPA paid", value: data.summary.cpa === null ? null : rp(Number(data.summary.cpa)), note: "Biaya per order lunas" },
              { label: "ROAS internal", value: data.summary.roas === null ? null : mult(data.summary.roas), note: "Omzet teratribusi ÷ belanja" },
            ]}
          />
          <DailySpend data={data} from={from} to={to} className={styles.panel} />
          {sync ? (
            <Panel title="Status sinkron Meta" className={styles.panel} aria-label="Status sinkron Meta">
              <Row
                label="Biaya harian"
                sub={sync.daily.today_partial ? "Hari berjalan diperbarui berkala; belum tutup" : "Seluruh hari pada rentang"}
                value={
                  <StatusBadge tone={sync.daily.complete ? "green" : "amber"}>
                    {sync.daily.complete ? "Lengkap" : `${sync.daily.missing_days.length} hari belum ada`}
                  </StatusBadge>
                }
              />
              <Row
                label="Jangkauan dan frekuensi"
                sub="Diambil langsung untuk tingkat dan rentang ini, tidak dijumlahkan dari harian"
                value={<StatusBadge tone={sync.period.complete ? "green" : "gray"}>{sync.period.complete ? "Lengkap" : "Belum diambil"}</StatusBadge>}
              />
              <Row label="Sinkron lengkap terakhir" value={sync.last_complete_at ? `${fmtTime(sync.last_complete_at)} WIB` : "—"} />
              <ReconStatusRows reconciliation={data.reconciliation} fullReport={data.full_report} />
              {sync.csv_recovery_active ? <Row label="Sumber cadangan" sub="Sebagian hari berasal dari impor CSV yang disetujui pemilik" value={<StatusBadge tone="amber">CSV aktif</StatusBadge>} /> : null}
              {sync.open_discrepancies > 0 ? <Row label="Selisih terbuka" sub="Baris lama tidak ada pada respons baru; tidak diubah jadi nol" value={<StatusBadge tone="amber">{num(sync.open_discrepancies)}</StatusBadge>} /> : null}
              {data.recommendations.reasons.length > 0 ? (
                <Notice tone="amber">{`Saran iklan ditahan: ${data.recommendations.reasons.map((r) => REASON_LABEL[r] ?? r).join("; ")}.`}</Notice>
              ) : sync.reasons.includes("META_REACH_UNAVAILABLE") ? (
                <Notice tone="amber">Jangkauan dan frekuensi belum lengkap. Hanya penilaian fatigue yang ditahan.</Notice>
              ) : null}
            </Panel>
          ) : null}
          {!sync && data.reconciliation ? (
            <Panel title="Status laporan Meta" className={styles.panel} aria-label="Status laporan Meta">
              <ReconStatusRows reconciliation={data.reconciliation} fullReport={data.full_report} />
            </Panel>
          ) : null}
          {data.reconciliation ? <ReconciliationPanel className={styles.panel} /> : null}
          {sync ? <CsvImportPanel className={styles.panel} /> : null}
          {sync ? <Tabs label="Tingkat laporan" items={LEVELS.map((l) => ({ value: l.value, label: l.label, href: tabHref(l.value) }))} value={level} className={styles.levelTabs} /> : null}
          <Panel
            title={level === "ad" ? "Performa per iklan" : `Performa per ${LEVELS.find((l) => l.value === level)!.label.toLowerCase()}`}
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
              caption={level === "ad" ? "Performa per iklan" : `Performa per ${LEVELS.find((l) => l.value === level)!.label.toLowerCase()}`}
              tall
              chevron={false}
              columns={sync ? [...columns.slice(0, 3), ...extraColumns, ...columns.slice(3)] : columns}
              rows={data.rows}
              getKey={(r) => r.id}
              getHref={level === "ad" ? (r) => `/iklan/${r.id}${custom ? qs({ from, to }) : ""}` : undefined}
            />
          </Panel>
          {data.purchase_value_status === "unvalidated" ? <Notice tone="amber" className={styles.panel}>{UNVALIDATED_NOTE}</Notice> : null}
          <Tiles
            label="Menurut Meta (atribusi)"
            className={styles.tiles}
            items={[
              { label: "Nilai pembelian Meta", value: data.summary.meta.purchase_value === null ? null : rp(Number(data.summary.meta.purchase_value)), note: "Menurut Meta (atribusi), bukan uang masuk" },
              { label: "ROAS Meta", value: data.summary.meta.roas === null ? null : mult(data.summary.meta.roas), note: "Nilai pembelian Meta ÷ belanja" },
              { label: "CPA Meta", value: data.summary.meta.cpa === null ? null : rp(Number(data.summary.meta.cpa)), note: "Belanja ÷ pembelian menurut Meta" },
              { label: "Estimasi profit Meta", value: data.summary.meta.profit === null ? null : rp(Number(data.summary.meta.profit)), note: "Nilai pembelian Meta − belanja" },
            ]}
          />
          <Panel title="Rincian menurut Meta (atribusi)" className={styles.panel}>
            <DataTable caption="Performa menurut Meta (atribusi)" tall columns={metaColumns} rows={data.rows} getKey={(r) => r.id} />
          </Panel>
          {att ? (
            <Panel title="Cakupan atribusi" className={styles.panel} aria-label="Cakupan atribusi">
              <Row label="Teratribusi" sub={`Klik iklan terverifikasi atau UTM checkout yang menunjuk satu iklan${att.name_matched ? `; ${num(att.name_matched)} di antaranya cocok nama` : ""}`} value={num(att.attributed)} />
              <Row label="Belum cocok" sub="Tanpa bukti klik atau UTM iklan" value={num(att.unmatched)} />
              <Row label="Ambigu" sub="Beberapa iklan pada klik terakhir, atau nama iklan dipakai ganda" value={num(att.ambiguous)} />
              <Row label="UTM checkout saja" sub="UTM tidak menunjuk satu iklan yang dikenal; tanpa kredit iklan" value={num(att.checkout_utm_only)} />
              <Row label="Organik" value={num(att.organic)} />
              <Row label="Dibantu WhatsApp" sub={`Terpisah dari kelas utama. Omzet ${rp(Number(att.whatsapp_assisted_revenue))} sudah ada di omzet bisnis, bukan tambahan`} value={num(att.whatsapp_assisted)} />
            </Panel>
          ) : null}
          <Notice>
            {data.simulation ? "Contoh memakai ID iklan yang sudah dipetakan. " : ""}Tinjau kematangan data sebelum memutuskan budget. Klik baris untuk melihat bukti dan mencatat keputusan.
            {data.frequency_note ? ` ${data.frequency_note}` : ""}
          </Notice>
        </>
      )}
    </>
  );
}
