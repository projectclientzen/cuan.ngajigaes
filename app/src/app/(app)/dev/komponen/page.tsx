import { Clock, FlaskConical, Megaphone, ShoppingBag, TrendingUp, Wallet } from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/PageHeader";
import {
  DataTable,
  EmptyState,
  EvaluationBadge,
  GoalCard,
  MetricCard,
  MetricCardSkeleton,
  Notice,
  Panel,
  PanelSkeleton,
  PriorityItem,
  ProductCover,
  Row,
  SourceHealth,
  StatusBadge,
  Tiles,
  ToastProvider,
  WarningBanner,
  Button,
  changePct,
  type AdEvaluationInput,
  type Column,
} from "@/components/ui";
import { mult, num, parseMoney, pct, rp } from "@/domain/format";
import ads from "@/demo/fixtures/ads-insights.json";
import overview from "@/demo/fixtures/overview.json";
import stale from "@/demo/fixtures/overview-meta-stale.json";
import type { DataState, IntegrationItem } from "@/types/api";
import { InteractiveDemo } from "./InteractiveDemo";
import { TrendDemo, type SeriesRowAll } from "./TrendDemo";
import styles from "./gallery.module.css";

export const metadata: Metadata = { title: "Galeri komponen" };

type MetricKey = "paid_revenue" | "paid_orders" | "ad_spend" | "operating_profit";
const KPI: { key: MetricKey; label: string; hue: string; icon: React.ReactNode; money: boolean; kind: "benefit" | "cost"; href: string }[] = [
  { key: "paid_revenue", label: "Omzet lunas", hue: "#09866c", icon: <Wallet size={17} />, money: true, kind: "benefit", href: "/data" },
  { key: "paid_orders", label: "Order lunas", hue: "#447ccc", icon: <ShoppingBag size={17} />, money: false, kind: "benefit", href: "/data" },
  { key: "ad_spend", label: "Belanja iklan", hue: "#ce8323", icon: <Megaphone size={17} />, money: true, kind: "cost", href: "/iklan" },
  { key: "operating_profit", label: "Laba operasional", hue: "#8062be", icon: <TrendingUp size={17} />, money: true, kind: "benefit", href: "/keuangan" },
];

const series: SeriesRowAll[] = overview.series.map((s) => ({
  date: s.date,
  paid_revenue: Number(s.paid_revenue),
  paid_orders: s.paid_orders,
  ad_spend: Number(s.ad_spend),
  operating_profit: Number(s.operating_profit),
}));
const currentSeries = series.slice(-15);

function fromFixture(src: typeof overview | typeof stale) {
  const metrics = src.metrics as Record<string, { value: string | number | null; state: string }>;
  const prev = src.previous as Record<string, string | number | null>;
  return KPI.map((k) => {
    const m = metrics[k.key] as { value: string | number | null; state: string };
    const num_ = m.value == null ? null : Number(m.value);
    return {
      ...k,
      value: num_ == null ? null : k.money ? rp(num_) : num(num_),
      state: m.state as DataState,
      delta: changePct(num_, prev[k.key] == null ? null : Number(prev[k.key])),
      spark: currentSeries.map((r) => r[k.key]),
    };
  });
}

const adRows = ads.items.map((a) => {
  const spend = Number(a.spend);
  const revenue = Number(a.paid_revenue);
  const ctr = a.impressions ? (a.link_clicks / a.impressions) * 100 : null;
  const roas = spend ? revenue / spend : null;
  let ev: AdEvaluationInput = "watch";
  if (a.paid_orders === 0) ev = "no_orders";
  else if (a.frequency_previous && a.frequency / a.frequency_previous >= 1.2 && (roas ?? 0) < 2.5) ev = "fatigue";
  else if ((roas ?? 0) >= 3.5) ev = "ok";
  return { id: a.ad_id, name: a.name, campaign: a.campaign_name, spend, ctr, paid: a.paid_orders, cpa: parseMoney(a.cpa_paid), roas, ev };
});
type AdRow = (typeof adRows)[number];

const adColumns: Column<AdRow>[] = [
  { key: "name", header: "Nama iklan", width: "1.45fr", widths: { 767: "1fr" }, cell: (r) => (<><b>{r.name}</b><small>{r.campaign}</small></>) },
  { key: "spend", header: "Belanja", width: "1fr", widths: { 767: "26%" }, cell: (r) => rp(r.spend) },
  { key: "ctr", header: "CTR", width: ".7fr", hideBelow: 767, cell: (r) => (r.ctr == null ? "—" : pct(r.ctr, 2)) },
  { key: "paid", header: "Paid", width: ".45fr", hideBelow: 767, cell: (r) => r.paid },
  { key: "cpa", header: "CPA paid", width: ".85fr", hideBelow: 767, cell: (r) => (r.cpa == null ? "—" : rp(r.cpa)) },
  { key: "roas", header: "ROAS", width: ".65fr", widths: { 767: "19%" }, cell: (r) => <b>{r.roas == null ? "—" : mult(r.roas)}</b> },
  { key: "status", header: "Status", width: ".9fr", hideBelow: 767, cell: (r) => <EvaluationBadge evaluation={r.ev} /> },
];

interface Prod {
  id: string;
  name: string;
  kind: string;
  color: string;
  cover?: string;
  units: number;
  revenue: number;
}
const products: Prod[] = [
  { id: "p0", name: "365 Hari Bersama Al-Qur’an", kind: "E-book", color: "#0c6453", cover: "365", units: 207, revenue: 20493000 },
  { id: "p1", name: "Ngaji Pernikahan", kind: "Kelas", color: "#3f5688", units: 90, revenue: 13410000 },
  { id: "p2", name: "Fiqih Thaharah", kind: "E-book", color: "#9b553a", units: 125, revenue: 9875000 },
  { id: "p3", name: "Panduan Lengkap Ibadah Harian Keluarga Muslim dari Pagi sampai Malam Hari, Edisi Revisi dan Diperluas Tahun 2026", kind: "Paket kelas", color: "#7a4c80", units: 1234, revenue: 1234567890123 },
];
const prodColumns: Column<Prod>[] = [
  {
    key: "p",
    header: "Produk",
    cell: (p) => (
      <span style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0 }}>
        <ProductCover color={p.color} label={p.cover} />
        <span style={{ minWidth: 0 }}>
          <b>{p.name}</b>
          <small>{p.kind}</small>
        </span>
      </span>
    ),
  },
  { key: "u", header: "Terjual", width: "15%", widths: { 900: "13%", 767: "12%" }, cell: (p) => num(p.units) },
  { key: "r", header: "Omzet", width: "24%", widths: { 900: "25%", 767: "27%" }, cell: (p) => <b>{rp(p.revenue)}</b> },
];

const integrations: IntegrationItem[] = [
  { key: "scalev", name: "Scalev", status: "live", last_success_at: "2026-12-15T23:59:00+07:00", simulated: true },
  { key: "meta", name: "Meta Ads", status: "stale", last_success_at: "2026-12-15T21:30:00+07:00", simulated: true },
  { key: "woowa", name: "WooWa", status: "pending_validation", last_success_at: null, simulated: true },
];

export default function Page() {
  if (process.env.APP_MODE === "live") notFound();
  const normal = fromFixture(overview);
  const meta = fromFixture(stale);
  const tgt = overview.target;
  const goal = Number(tgt.value);
  const actual = Number(overview.metrics.paid_revenue.value);
  const dailyNeed = Number(tgt.daily_required);
  const asOf = "Meta terakhir 21.30 WIB";

  return (
    <>
      <PageHeader title="Galeri komponen" sub="Hanya untuk pengembangan (tidak tersedia di APP_MODE=live). Data dari fixture simulasi." />

      <section className={styles.section} aria-labelledby="g-kpi">
        <h2 id="g-kpi">MetricCard · normal</h2>
        <div className={styles.kpis}>
          {normal.map((k) => (
            <MetricCard key={k.key} label={k.label} icon={k.icon} hue={k.hue} value={k.value} state={k.state} delta={k.delta} kind={k.kind} spark={k.spark} href={k.href} />
          ))}
        </div>
      </section>

      <section className={styles.section} aria-labelledby="g-kpi-stale">
        <h2 id="g-kpi-stale">MetricCard · Meta terlambat (stale)</h2>
        <div style={{ marginBottom: 20 }}>
          <WarningBanner href="/pengaturan">Biaya Meta terakhir 21.30 WIB. Laba sementara, saran iklan ditahan.</WarningBanner>
        </div>
        <div className={styles.kpis}>
          {meta.map((k) => (
            <MetricCard key={k.key} label={k.label} icon={k.icon} hue={k.hue} value={k.value} state={k.state} delta={k.delta} kind={k.kind} spark={k.spark} href={k.href} reason={k.state === "stale" ? asOf : undefined} />
          ))}
        </div>
      </section>

      <section className={styles.section} aria-labelledby="g-kpi-edge">
        <h2 id="g-kpi-edge">MetricCard · null, nol, tak sebanding, nominal panjang, tidak lengkap</h2>
        <div className={styles.kpis}>
          <MetricCard label="Laba operasional" icon={<TrendingUp size={17} />} hue="#8062be" value={null} state="unavailable" reason="Biaya belum diinput" />
          <MetricCard label="Belanja iklan" icon={<Megaphone size={17} />} hue="#ce8323" value={rp(0)} delta={null} kind="cost" spark={[0, 0, 0, 0]} href="/iklan" />
          <MetricCard label="Omzet lunas" icon={<Wallet size={17} />} hue="#09866c" value="Rp1.234.567.890.123" delta={12.4} spark={[1, 3, 2, 5, 4, 6]} href="/data" />
          <MetricCard label="Laba operasional" icon={<TrendingUp size={17} />} hue="#8062be" value={rp(28176825)} state="incomplete" reason="HPP produk belum lengkap" spark={[2, 1, 3, 2, 4]} href="/keuangan" />
          <MetricCard label="Order lunas" icon={<ShoppingBag size={17} />} hue="#447ccc" value={num(523)} delta={-8.3} spark={[5, 4, 4, 3, 2]} href="/data" />
          <MetricCard label="Laba operasional" icon={<TrendingUp size={17} />} hue="#8062be" value={rp(-1250000)} delta={-120} spark={[2, 1, -1, -2]} href="/keuangan" />
          <MetricCard label="Order lunas" icon={<ShoppingBag size={17} />} hue="#447ccc" value={num(0)} delta={0} spark={[0, 0]} />
          <MetricCardSkeleton />
        </div>
      </section>

      <section className={styles.section} aria-labelledby="g-trend">
        <h2 id="g-trend">TrendChart · MetricPicker · DateFilter</h2>
        <div className={styles.layout}>
          <TrendDemo series={series} />
          <div className={styles.stack}>
            <GoalCard monthLabel="Desember" goal={goal} actual={actual} dailyNeed={dailyNeed} canEdit editHref="/target" />
          </div>
        </div>
      </section>

      <section className={styles.section} aria-labelledby="g-goal">
        <h2 id="g-goal">GoalCard · terlampaui 120%, tercapai, target kosong, tanpa izin, nominal panjang</h2>
        <div className={styles.cols3}>
          <GoalCard monthLabel="November" goal={80000000} actual={96000000} dailyNeed={0} canEdit editHref="/target" />
          <GoalCard monthLabel="Januari" goal={null} actual={null} dailyNeed={null} canEdit editHref="/target" />
          <GoalCard monthLabel="Februari" goal={null} actual={null} dailyNeed={null} canEdit={false} />
          <GoalCard monthLabel="Desember" goal={80000000} actual={52007000} dailyNeed={null} canEdit={false} />
          <GoalCard monthLabel="Desember" goal={1234567890123} actual={52007000} dailyNeed={80000000000} canEdit editHref="/target" />
          <PanelSkeleton height={337} />
        </div>
      </section>

      <section className={styles.section} aria-labelledby="g-ads">
        <h2 id="g-ads">Tiles · DataTable (iklan) · StatusBadge</h2>
        <div className={styles.stack}>
          <Tiles
            label="Ringkasan iklan"
            items={[
              { label: "Belanja Meta", value: rp(12729000), note: "Termasuk iklan tanpa order" },
              { label: "Order teratribusi", value: num(438), note: `${ads.unattributed_paid_orders} tanpa atribusi iklan` },
              { label: "CPA paid", value: rp(29062), note: "Biaya per order lunas" },
              { label: "ROAS internal", value: mult(3.43), note: "Omzet teratribusi ÷ belanja" },
            ]}
          />
          <Panel title="Performa per iklan" action={<StatusBadge tone="green">Meta · 23.30 WIB</StatusBadge>}>
            <DataTable caption="Performa per iklan" columns={adColumns} rows={adRows} getKey={(r) => r.id} getHref={(r) => `/iklan/${r.id}`} tall chevron={false} />
          </Panel>
          <div className={styles.badges}>
            {(["ok", "watch", "fatigue", "insufficient", "no_orders", "held"] as AdEvaluationInput[]).map((e) => (
              <EvaluationBadge key={e} evaluation={e} />
            ))}
            <StatusBadge tone="blue">Siap</StatusBadge>
            <StatusBadge tone="amber" icon={<Clock size={12} aria-hidden="true" />}>Sementara</StatusBadge>
          </div>
        </div>
      </section>

      <section className={styles.section} aria-labelledby="g-prod">
        <h2 id="g-prod">DataTable (produk) · ProductCover · kosong · memuat</h2>
        <div className={styles.cols2}>
          <Panel title="Produk terlaris" action={<Button variant="link" href="/produk">Lihat semua</Button>}>
            <DataTable caption="Produk terlaris" columns={prodColumns} rows={products} getKey={(p) => p.id} getHref={(p) => `/produk/${p.id}`} />
          </Panel>
          <div className={styles.stack}>
            <Panel title="Kosong">
              <EmptyState message="Belum ada order pada periode ini." action={<Button size="small">Atur ulang filter</Button>} />
            </Panel>
            <Panel title="Memuat">
              <DataTable caption="Memuat" columns={prodColumns} rows={[]} getKey={(p) => p.id} loading />
            </Panel>
          </div>
        </div>
      </section>

      <section className={styles.section} aria-labelledby="g-misc">
        <h2 id="g-misc">PriorityItem · Row · SourceHealth · Notice</h2>
        <div className={styles.cols3}>
          <Panel pad title="Perlu perhatian" action={<StatusBadge tone="amber">3</StatusBadge>}>
            <PriorityItem icon={<Clock size={18} />} tone="amber" title="6 tugas CS terbuka" sub="Tindak lanjuti order tertunda" href="/kontak" />
            <PriorityItem icon={<Megaphone size={18} />} tone="red" title="Periksa performa iklan" sub="1 materi perlu ditinjau" href="/iklan" />
            <PriorityItem icon={<FlaskConical size={18} />} tone="blue" title="1 produk siap diuji" sub="Jurnal Syukur Harian" href="/produk" />
          </Panel>
          <Panel pad title="Laba rugi">
            <Row label="Omzet lunas" value={rp(52007000)} href="/data" />
            <Row label="HPP produk" value={`− ${rp(6276000)}`} />
            <Row label="Laba kotor" value={rp(45731000)} variant="subtotal" />
            <Row label="Biaya transaksi" sub="2,5% dari omzet" value={`− ${rp(1300175)}`} />
            <Row label="Nominal sangat panjang untuk uji pemenggalan" value={rp(1234567890123)} />
          </Panel>
          <Panel pad title="Integrasi data">
            <SourceHealth items={integrations} />
          </Panel>
        </div>
        <div className={styles.cols2} style={{ marginTop: 4 }}>
          <div>
            <Notice>Contoh memakai ID iklan yang sudah dipetakan. Tinjau kematangan data sebelum memutuskan budget.</Notice>
            <Notice tone="amber">Data Meta tertunda. Evaluasi ditahan sampai sinkronisasi selesai.</Notice>
          </div>
          <div>
            <Notice tone="red">Gagal memuat data pesanan. Coba lagi beberapa saat.</Notice>
          </div>
        </div>
      </section>

      <section className={styles.section} aria-labelledby="g-int">
        <h2 id="g-int">Tabs · SearchInput · Button · Dialog · Toast · Pager</h2>
        <ToastProvider>
          <InteractiveDemo />
        </ToastProvider>
      </section>
    </>
  );
}
