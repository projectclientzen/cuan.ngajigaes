"use client";

import { ArrowRight, Megaphone, Plus, ShoppingBag, TrendingUp, Wallet } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { PageHeader } from "@/components/PageHeader";
import {
  Button,
  DataTable,
  EmptyState,
  MetricCard,
  MetricCardSkeleton,
  Notice,
  Panel,
  PanelSkeleton,
  Row,
  StatusBadge,
  Tabs,
  Tiles,
  changePct,
  type Column,
} from "@/components/ui";
import { fmtDate, fmtDateTime, mult, num, pct, rp } from "@/domain/format";
import type { FinanceCostRow, FinanceCostsResponse, FinanceExpense, FinanceExpensesResponse, FinanceFundsResponse, FinanceKpi, FinancePayout, FinanceResponse } from "@/types/api";
import { ApiRequestError, apiFetch, useApi } from "@/features/api";
import { ExportButton } from "@/features/ExportButton";
import { CostDialog } from "@/features/finance/CostDialog";
import { ExpenseDetailDialog, ExpenseDialog } from "@/features/finance/ExpenseDialog";
import { moneyText, parseRp, PAYOUT_STATUS, RECON_OUTCOME } from "@/features/finance/format";
import { ReconcileDialog } from "@/features/finance/ReconcileDialog";
import { PeriodFilter } from "@/features/PeriodFilter";
import { periodLabel, qs, readPeriod } from "@/features/period";
import { LoadError, MetaBanner } from "@/features/ui";
import styles from "./keuangan.module.css";

const TABS = [
  { value: "laba-rugi", label: "Laba rugi" },
  { value: "biaya", label: "Biaya" },
  { value: "pencairan", label: "Pencairan" },
  { value: "rekonsiliasi", label: "Rekonsiliasi" },
] as const;
type TabKey = (typeof TABS)[number]["value"];

const REVALIDATE = ["order", "payment", "refund", "target", "source", "ad", "product"] as const;
const MONTHS = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];
const monthName = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1] ?? m}`;

const sub = (from: string, to: string) => `Laporan manajemen · ${periodLabel(from, to)}`;

export function KeuanganView() {
  const sp = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const { from, to } = readPeriod(sp);
  const tab: TabKey = TABS.find((t) => t.value === sp.get("tab"))?.value ?? "laba-rugi";
  const { data, error, reload } = useApi<FinanceResponse>(`/api/v1/finance${qs({ from, to })}`, { revalidateOn: REVALIDATE });

  function setTab(v: string) {
    const next = new URLSearchParams(sp.toString());
    if (v === "laba-rugi") next.delete("tab");
    else next.set("tab", v);
    next.delete("kelas");
    const q = next.toString();
    router.replace(q ? `${pathname}?${q}` : pathname, { scroll: false });
  }

  return (
    <>
      <MetaBanner meta={data?.sources.meta} />
      <PageHeader
        title="Keuangan"
        sub={sub(from, to)}
        actions={
          <>
            <PeriodFilter />
            <ExportButton kind="finance" filters={{ from, to }} disabled={!data} />
          </>
        }
      />
      {error ? (
        <LoadError error={error} onRetry={reload} what="laporan keuangan" />
      ) : !data ? (
        <>
          <div className={styles.kpis}>
            {[0, 1, 2, 3].map((i) => (
              <MetricCardSkeleton key={i} />
            ))}
          </div>
          <div className={styles.layout}>
            <PanelSkeleton height={520} label="Memuat laba rugi" />
            <PanelSkeleton height={337} label="Memuat anggaran" />
          </div>
        </>
      ) : (
        <>
          <Kpis data={data} from={from} to={to} />
          <Tabs className={styles.tabs} label="Bagian keuangan" items={TABS} value={tab} onChange={setTab} />
          {tab === "laba-rugi" ? <LabaRugi data={data} from={from} to={to} onTab={setTab} /> : null}
          {tab === "biaya" ? <Biaya data={data} from={from} to={to} onChanged={reload} /> : null}
          {tab === "pencairan" || tab === "rekonsiliasi" ? <Dana view={tab} from={from} to={to} /> : null}
        </>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// KPI
// ---------------------------------------------------------------------------------------------
const KPI_META: Record<FinanceKpi["key"], { label: string; hue: string; icon: ReactNode; money: boolean; cost?: boolean }> = {
  paid_revenue: { label: "Omzet lunas", hue: "#09866c", icon: <Wallet size={17} aria-hidden="true" />, money: true },
  paid_orders: { label: "Order lunas", hue: "#447ccc", icon: <ShoppingBag size={17} aria-hidden="true" />, money: false },
  ad_spend: { label: "Belanja iklan", hue: "#ce8323", icon: <Megaphone size={17} aria-hidden="true" />, money: true, cost: true },
  operating_profit: { label: "Laba operasional", hue: "#8062be", icon: <TrendingUp size={17} aria-hidden="true" />, money: true },
};

function Kpis({ data, from, to }: { data: FinanceResponse; from: string; to: string }) {
  const href: Record<FinanceKpi["key"], string> = {
    paid_revenue: `/data${qs({ status: "paid", from, to })}`,
    paid_orders: `/data${qs({ status: "paid", from, to })}`,
    ad_spend: `/iklan${qs({ from, to })}`,
    operating_profit: `/keuangan${qs({ from, to })}`,
  };
  return (
    <div className={styles.kpis}>
      {data.kpis.map((k) => {
        const m = KPI_META[k.key];
        const cur = k.value === null ? null : Number(k.value);
        const prev = k.previous === null ? null : Number(k.previous);
        return (
          <MetricCard
            key={k.key}
            label={m.label}
            icon={m.icon}
            hue={m.hue}
            value={cur === null ? null : m.money ? rp(cur) : num(cur)}
            state={k.state}
            delta={changePct(cur, prev)}
            kind={m.cost ? "cost" : "benefit"}
            spark={k.series.map((s) => (s.value === null ? null : Number(s.value)))}
            href={href[k.key]}
          />
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Gross profit (omzet lunas − belanja Meta) dan "setelah fee"
// ---------------------------------------------------------------------------------------------
function GrossPanel({ data, from, to }: { data: FinanceResponse; from: string; to: string }) {
  const g = data.gross;
  const money = (v: string | null, minus = false) => (v === null ? "Belum tersedia" : moneyText(v, { minus }));
  const omzet = data.statement.lines.find((l) => l.key === "paid_revenue")?.amount ?? null;
  return (
    <Panel pad title="Gross profit" action={g.state === "stale" || g.state === "partial" ? <StatusBadge tone="amber">Sementara</StatusBadge> : undefined}>
      <Row label="Omzet lunas" value={money(omzet)} href={`/data${qs({ status: "paid", from, to })}`} />
      <Row label="Belanja iklan Meta" value={money(g.spend, true)} href={`/iklan${qs({ from, to })}`} />
      <Row label="Gross profit" value={money(g.profit)} variant="subtotal" />
      <Row label="ROAS" sub="Omzet lunas ÷ belanja Meta" value={g.roas === null ? "–" : mult(g.roas)} />
      <Row
        label="Fee pembayaran dan Scalev"
        sub={g.fee_pending_orders > 0 ? `${num(g.fee_pending_orders)} order menunggu data fee` : undefined}
        value={g.fee === null ? "Tertunda" : money(g.fee, true)}
      />
      <Row
        label="Gross profit setelah fee"
        sub={g.fee_state === "complete" || g.profit_after_fee === null ? undefined : "Sementara, fee belum lengkap"}
        value={money(g.profit_after_fee)}
        variant="subtotal"
      />
    </Panel>
  );
}

// ---------------------------------------------------------------------------------------------
// Laba rugi
// ---------------------------------------------------------------------------------------------
function LabaRugi({ data, from, to, onTab }: { data: FinanceResponse; from: string; to: string; onTab: (t: string) => void }) {
  const s = data.statement;
  const hasRefunds = data.counts.refunds > 0;
  const lines = s.lines.filter((l) => hasRefunds || (l.key !== "refunds" && l.key !== "net_sales"));
  const causeFor = (key: string) => s.causes.filter((c) => c.line === key);
  const b = data.budget;
  const limit = parseRp(b.limit);
  const spent = parseRp(b.spent);
  const usedPct = b.used_pct === null ? 0 : Math.min(100, b.used_pct);

  return (
    <div className={styles.layout}>
      <Panel
        pad
        title="Laba rugi"
        action={s.provisional ? <StatusBadge tone="amber">Laba sementara</StatusBadge> : <StatusBadge tone="gray">IDR</StatusBadge>}
      >
        {lines.map((l) => {
          const subtext = causeFor(l.key)[0]?.label;
          const text = l.amount === null ? (l.state === "unavailable" ? "Belum tersedia" : "Belum dicatat") : moneyText(l.amount, { minus: l.kind === "minus" });
          return (
            <Row
              key={l.key}
              label={l.label}
              sub={subtext}
              value={text}
              variant={l.kind === "subtotal" ? "subtotal" : undefined}
              href={l.href}
            />
          );
        })}
        {s.provisional ? (
          <Notice tone="amber" className={styles.note}>
            <>
              Laba ini sementara. Komponen yang masih kurang:
              <ul className={styles.causes}>
                {s.causes.map((c) => (
                  <li key={c.code}>
                    {c.label}
                    {c.code === "HPP_MISSING" ? (
                      <>
                        {" · "}
                        <button type="button" onClick={() => onTab("biaya")} style={{ all: "unset", cursor: "pointer", fontWeight: 620, textDecoration: "underline" }}>
                          Isi HPP
                        </button>
                      </>
                    ) : null}
                    {c.code === "VARIABLE_NOT_RECORDED" || c.code === "OPERATING_NOT_RECORDED" ? (
                      <>
                        {" · "}
                        <Link href={`/keuangan${qs({ tab: "biaya", from, to })}`}>Catat biaya</Link>
                      </>
                    ) : null}
                  </li>
                ))}
              </ul>
            </>
          </Notice>
        ) : null}
        {data.note ? (
          <Notice className={styles.note}>{data.note}</Notice>
        ) : null}
        {s.variable_breakdown.length > 1 ? (
          <Notice className={styles.note}>
            Biaya variabel: {s.variable_breakdown.map((v) => `${v.label} ${rp(Number(v.amount))}`).join(" · ")}
          </Notice>
        ) : null}
      </Panel>

      <div className={styles.col}>
        <GrossPanel data={data} from={from} to={to} />
        <Panel pad title={`Anggaran ${monthName(b.month)}`} action={b.state === "stale" ? <StatusBadge tone="amber">Sementara</StatusBadge> : undefined}>
          <Row
            label="Pagu iklan"
            value={limit === null ? "Belum diatur" : rp(limit)}
            href={limit === null ? "/target" : undefined}
          />
          <Row label="Terpakai" value={spent === null ? "Belum tersedia" : rp(spent)} />
          {limit !== null && limit > 0 ? (
            <>
              <div className={`${styles.bar} ${b.exhausted ? styles.hot : ""}`} role="progressbar" aria-label="Pagu iklan terpakai" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(usedPct)}>
                <i style={{ width: `${usedPct}%` }} />
              </div>
              {b.exhausted ? <Notice tone="amber" live>Pagu iklan sudah habis atau terlampaui ({pct(b.used_pct ?? 0)}). Tinjau sebelum menambah belanja.</Notice> : null}
            </>
          ) : null}
          <Row label="Sisa pagu" value={b.remaining === null ? "Belum tersedia" : rp(Number(b.remaining))} />
          {b.topup_count > 0 ? <Row label="Top-up akun iklan" sub="Perpindahan dana, bukan beban" value={rp(Number(b.topups))} /> : null}
          <div style={{ marginTop: 16 }}>
            <Button variant="link" href={`/iklan${qs({ from, to })}`} iconAfter={<ArrowRight size={15} aria-hidden="true" />}>
              Lihat performa iklan
            </Button>
          </div>
        </Panel>

        <Panel pad title="Status pembayaran">
          <Row label="Lunas" sub="Order unik" value={num(data.counts.paid_orders)} href={`/data${qs({ status: "paid", from, to })}`} />
          <Row label="Menunggu" sub="Belum masuk omzet" value={num(data.counts.pending_orders)} href={`/data${qs({ status: "pending", from, to })}`} />
          {data.funds_available ? (
            <div style={{ marginTop: 16 }}>
              <Button variant="link" onClick={() => onTab("pencairan")} iconAfter={<ArrowRight size={15} aria-hidden="true" />}>
                Lihat pencairan
              </Button>
            </div>
          ) : (
            <Notice className={styles.note}>{data.simulation ? "Pencairan bank belum tersedia di data simulasi." : "Pencairan bank belum tersedia."}</Notice>
          )}
        </Panel>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Biaya dan HPP
// ---------------------------------------------------------------------------------------------
const CLASS_TABS = [
  { value: "all", label: "Semua" },
  { value: "variable", label: "Variabel" },
  { value: "operating", label: "Operasional" },
] as const;

function Biaya({ data, from, to, onChanged }: { data: FinanceResponse; from: string; to: string; onChanged: () => void }) {
  const sp = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const kelas = (sp.get("kelas") === "variable" || sp.get("kelas") === "operating" ? sp.get("kelas") : "all") as "all" | "variable" | "operating";
  const url = `/api/v1/finance/expenses${qs({ from, to, ...(kelas !== "all" ? { kelas } : {}), limit: "25" })}`;
  const exp = useApi<FinanceExpensesResponse>(url, { revalidateOn: REVALIDATE });
  const costs = useApi<FinanceCostsResponse>("/api/v1/finance/costs", { revalidateOn: ["product", "order", "source"] });
  const [more, setMore] = useState<{ key: string; rows: FinanceExpense[]; next: string | null } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const [detail, setDetail] = useState<FinanceExpense | null>(null);
  const [costRow, setCostRow] = useState<FinanceCostRow | null>(null);

  const reloadAll = useCallback(() => {
    setMore(null);
    exp.reload();
    costs.reload();
    onChanged();
  }, [exp, costs, onChanged]);

  const extra = more && more.key === url ? more : null;
  const rows = [...(exp.data?.rows ?? []), ...(extra?.rows ?? [])];
  const next = extra ? extra.next : (exp.data?.next_cursor ?? null);

  async function loadMore() {
    if (!next) return;
    setLoadingMore(true);
    try {
      const r = await apiFetch<FinanceExpensesResponse>(`${url}&cursor=${next}`);
      setMore({ key: url, rows: [...(extra?.rows ?? []), ...r.rows], next: r.next_cursor });
    } finally {
      setLoadingMore(false);
    }
  }

  const columns: Column<FinanceExpense>[] = [
    { key: "d", header: "Tanggal", width: "16%", widths: { 767: "25%" }, cell: (e) => fmtDate(e.booked_on), align: "start" },
    {
      key: "c",
      header: "Biaya",
      width: "1.5fr",
      widths: { 767: "1fr" },
      align: "start",
      cell: (e) => (
        <span className={styles.cell}>
          <b>{e.category_label}</b>
          <small>{e.voided ? `Dibatalkan · ${e.void_reason}` : (e.note ?? e.external_ref ?? "—")}</small>
        </span>
      ),
    },
    { key: "k", header: "Jenis", width: "14%", hideBelow: 767, cell: (e) => <StatusBadge tone={e.cost_class === "variable" ? "blue" : "gray"}>{e.cost_class === "variable" ? "Variabel" : "Operasional"}</StatusBadge> },
    { key: "a", header: "Jumlah", width: "20%", widths: { 767: "30%" }, cell: (e) => <b style={e.voided ? { textDecoration: "line-through" } : undefined}>{rp(Number(e.amount))}</b> },
  ];

  const missing = data.statement.missing_costs;
  const costColumns: Column<FinanceCostRow>[] = [
    {
      key: "s",
      header: "Produk",
      width: "1.6fr",
      widths: { 767: "1fr" },
      align: "start",
      cell: (c) => (
        <span className={styles.cell}>
          <b>{c.name}</b>
          <small>{c.sku}</small>
        </span>
      ),
    },
    {
      key: "h",
      header: "HPP berlaku",
      width: "24%",
      widths: { 767: "36%" },
      cell: (c) =>
        c.current ? (
          <span className={styles.cell} style={{ justifyItems: "end" }}>
            <b>{rp(Number(c.current.unit_cost))}</b>
            {c.current.zero_confirmed ? <small>Nol dikonfirmasi</small> : null}
          </span>
        ) : (
          <StatusBadge tone="amber">Belum diisi</StatusBadge>
        ),
    },
    { key: "t", header: "Berlaku sejak", width: "22%", hideBelow: 767, cell: (c) => (c.current ? fmtDate(c.current.effective_at) : "—") },
    { key: "v", header: "Versi", width: "10%", hideBelow: 767, cell: (c) => num(c.versions.length) },
  ];

  return (
    <div className={styles.stack}>
      <Panel
        title="Biaya periode ini"
        action={
          exp.data?.can_write ? (
            <Button variant="primary" size="small" icon={<Plus size={15} aria-hidden="true" />} onClick={() => setNewOpen(true)}>
              Catat biaya
            </Button>
          ) : undefined
        }
      >
        <div className={styles.filters}>
          <Tabs
            label="Jenis biaya"
            items={CLASS_TABS}
            value={kelas}
            onChange={(v) => {
              const nextQ = new URLSearchParams(sp.toString());
              if (v === "all") nextQ.delete("kelas");
              else nextQ.set("kelas", v);
              router.replace(`${pathname}?${nextQ.toString()}`, { scroll: false });
            }}
          />
          {exp.data ? (
            <span className={styles.dim}>
              {num(exp.data.total_count)} baris · total aktif {rp(Number(exp.data.total_amount))}
            </span>
          ) : null}
        </div>
        {exp.error ? (
          <div className={styles.pad}>
            <LoadError error={exp.error} onRetry={exp.reload} what="daftar biaya" />
          </div>
        ) : !exp.data ? (
          <div className={styles.pad}>
            <PanelSkeleton height={260} label="Memuat biaya" />
          </div>
        ) : (
          <>
            <DataTable
              caption="Biaya periode ini"
              columns={columns}
              rows={rows}
              getKey={(e) => e.id}
              onRowClick={(e) => setDetail(e)}
              empty={<EmptyState message="Belum ada biaya tercatat pada periode ini. Biaya kosong membuat laba bersifat sementara." />}
            />
            {next ? (
              <div className={styles.more}>
                <Button size="small" onClick={loadMore} disabled={loadingMore}>
                  {loadingMore ? "Memuat…" : "Muat lebih banyak"}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </Panel>

      <Panel title={<span id="hpp">HPP per SKU</span>}>
        <div className={styles.pad}>
          {missing.length > 0 ? (
            <Notice tone="amber" live>
              HPP belum diisi untuk {missing.map((m) => `${m.name} (${num(m.items)} item)`).join(", ")}. Laba kotor sementara sampai HPP diisi.
            </Notice>
          ) : null}
          {costs.data && !costs.data.editable ? <Notice className={styles.note}>HPP pada data simulasi seragam dan tidak dapat diubah di sini.</Notice> : null}
        </div>
        {costs.error ? (
          <div className={styles.pad}>
            <LoadError error={costs.error} onRetry={costs.reload} what="HPP" />
          </div>
        ) : !costs.data ? (
          <div className={styles.pad}>
            <PanelSkeleton height={200} label="Memuat HPP" />
          </div>
        ) : (
          <DataTable
            caption="HPP per SKU"
            columns={costColumns}
            rows={costs.data.rows}
            getKey={(c) => c.product_id}
            onRowClick={costs.data.can_write && costs.data.editable ? (c) => setCostRow(c) : undefined}
            empty={<EmptyState message="Belum ada produk terpetakan di toko ini." />}
          />
        )}
      </Panel>

      <ExpenseDialog open={newOpen} onClose={() => setNewOpen(false)} defaultDate={to} onSaved={reloadAll} />
      <ExpenseDetailDialog expense={detail} canVoid={Boolean(exp.data?.can_write)} onClose={() => setDetail(null)} onChanged={reloadAll} />
      <CostDialog row={costRow} today={to} onClose={() => setCostRow(null)} onSaved={reloadAll} />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Pencairan dan rekonsiliasi
// ---------------------------------------------------------------------------------------------
function Dana({ view, from, to }: { view: "pencairan" | "rekonsiliasi"; from: string; to: string }) {
  const { data, error, reload } = useApi<FinanceFundsResponse>(`/api/v1/finance/funds${qs({ from, to })}`, { revalidateOn: ["order", "payment", "refund", "source"] });
  const [recon, setRecon] = useState<FinancePayout | null>(null);

  const columns = useMemo<Column<FinancePayout>[]>(
    () =>
      view === "pencairan"
        ? [
            {
              key: "r",
              header: "Pencairan",
              width: "1.3fr",
              widths: { 767: "1fr" },
              align: "start",
              cell: (p) => (
                <span className={styles.cell}>
                  <b>{p.external_ref}</b>
                  <small>Diajukan {fmtDateTime(p.requested_at)}</small>
                </span>
              ),
            },
            { key: "g", header: "Bruto", width: "16%", hideBelow: 767, cell: (p) => rp(Number(p.gross)) },
            { key: "d", header: "Potongan", width: "15%", hideBelow: 767, cell: (p) => `- ${rp(Number(p.deductions))}` },
            { key: "n", header: "Neto", width: "17%", widths: { 767: "30%" }, cell: (p) => <b>{rp(Number(p.net))}</b> },
            { key: "s", header: "Status", width: "15%", widths: { 767: "28%" }, cell: (p) => <StatusBadge tone={PAYOUT_STATUS[p.status]?.tone}>{PAYOUT_STATUS[p.status]?.label ?? p.status}</StatusBadge> },
          ]
        : [
            {
              key: "r",
              header: "Pencairan",
              width: "1.2fr",
              widths: { 767: "1fr" },
              align: "start",
              cell: (p) => (
                <span className={styles.cell}>
                  <b>{p.external_ref}</b>
                  <small>{p.bank_received_at ? `Masuk bank ${fmtDateTime(p.bank_received_at)}` : "Belum masuk bank"}</small>
                </span>
              ),
            },
            { key: "n", header: "Neto", width: "16%", hideBelow: 767, cell: (p) => rp(Number(p.net)) },
            { key: "b", header: "Di bank", width: "16%", widths: { 767: "28%" }, cell: (p) => (p.bank_amount === null ? "—" : rp(Number(p.bank_amount))) },
            { key: "f", header: "Selisih", width: "14%", widths: { 767: "22%" }, cell: (p) => (p.difference === null ? "—" : <b>{rp(Number(p.difference))}</b>) },
            {
              key: "s",
              header: "Pemeriksaan",
              width: "18%",
              widths: { 767: "26%" },
              cell: (p) => {
                const r = p.reconciliation;
                return r ? <StatusBadge tone={RECON_OUTCOME[r.outcome]?.tone}>{RECON_OUTCOME[r.outcome]?.label}</StatusBadge> : p.status === "received" ? <StatusBadge tone="amber">Belum diperiksa</StatusBadge> : <StatusBadge tone="gray">Menunggu bank</StatusBadge>;
              },
            },
          ],
    [view],
  );

  if (error) return <LoadError error={error} onRetry={reload} what="data pencairan" />;
  if (!data) return <PanelSkeleton height={420} label="Memuat pencairan" />;
  if (!data.available) {
    return (
      <Panel pad title={view === "pencairan" ? "Pencairan" : "Rekonsiliasi"}>
        <Notice>{data.reason ?? "Data pencairan belum tersedia."}</Notice>
        <p className={styles.balance}>Dana tidak ditebak dari omzet. Hubungkan sumber pencairan untuk melihat posisi dana.</p>
      </Panel>
    );
  }
  const bal = data.balances[0];
  return (
    <div className={styles.stack}>
      {view === "pencairan" ? (
        <Tiles
          label="Ringkasan pencairan"
          items={[
            { label: "Diajukan", value: rp(Number(data.requested)), note: "Belum dikirim" },
            { label: "Dalam perjalanan", value: rp(Number(data.in_transit)), note: "Belum masuk bank" },
            { label: "Masuk bank", value: rp(Number(data.bank_received)), note: "Sesuai mutasi bank" },
            { label: "Saldo tersedia", value: bal ? rp(Number(bal.available)) : null, note: bal ? `Snapshot ${fmtDateTime(bal.as_of)}` : "Belum ada snapshot" },
          ]}
        />
      ) : (
        <Tiles
          label="Ringkasan rekonsiliasi"
          items={[
            { label: "Dibayar", value: rp(Number(data.paid)), note: "Nilai transaksi" },
            { label: "Sudah cair", value: rp(Number(data.settled)), note: "Settled" },
            { label: "Belum cair", value: rp(Number(data.unsettled)), note: "Dibayar, belum settled" },
            { label: "Selisih bank", value: rp(Number(data.difference)), note: "Neto dikurangi mutasi bank" },
          ]}
        />
      )}
      <Panel title={view === "pencairan" ? "Daftar pencairan" : "Pencocokan pencairan dengan mutasi bank"}>
        <DataTable
          caption={view === "pencairan" ? "Daftar pencairan" : "Rekonsiliasi pencairan"}
          columns={columns}
          rows={data.payouts}
          getKey={(p) => p.id}
          onRowClick={view === "rekonsiliasi" && data.can_write ? (p) => (p.status === "received" ? setRecon(p) : undefined) : undefined}
          empty={<EmptyState message="Belum ada pencairan pada periode ini." />}
        />
        <div className={styles.pad}>
          {bal ? (
            <p className={styles.balance}>
              Saldo menurut penyedia ({bal.provider}) {rp(Number(bal.available))} tersedia dan {rp(Number(bal.pending))} tertahan per {fmtDateTime(bal.as_of)}. Saldo adalah snapshot terbaru dan tidak dijumlahkan lintas hari.
            </p>
          ) : null}
          {view === "rekonsiliasi" && data.can_write ? <p className={styles.balance}>Pilih pencairan yang sudah masuk bank untuk mencatat hasil pemeriksaan.</p> : null}
        </div>
      </Panel>
      <ReconcileDialog payout={recon} onClose={() => setRecon(null)} onSaved={reload} />
    </div>
  );
}

export type { ApiRequestError };
