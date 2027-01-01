"use client";

import { ArrowRight, Clock, FlaskConical, Megaphone, ShoppingBag, TrendingUp, Wallet } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useMemo, useState, type ReactNode } from "react";
import { PageHeader } from "@/components/PageHeader";
import {
  Button,
  DataTable,
  GoalCard,
  MetricCard,
  MetricCardSkeleton,
  MetricPicker,
  Panel,
  PanelSkeleton,
  PriorityItem,
  ProductCover,
  StatusBadge,
  TrendChart,
  buildTrendPoints,
  changePct,
  type Column,
} from "@/components/ui";
import { classifyDays, wibDay, type PointInfo, type StatusInput } from "@/domain/data-status";
import { roas } from "@/domain/finance";
import { fmtTime, mult, num, parseMoney, rp } from "@/domain/format";
import type { Permission } from "@/domain/permissions";
import type { OverviewMetricKey, OverviewPoint, OverviewResponse, Priority, TopProduct } from "@/types/api";
import { useApi } from "@/features/api";
import { ExportButton } from "@/features/ExportButton";
import { PeriodFilter } from "@/features/PeriodFilter";
import { qs, readPeriod } from "@/features/period";
import { TargetDialog, monthLabel } from "@/features/target/TargetDialog";
import { Forbidden, LoadError, MetaBanner } from "@/features/ui";
import styles from "./ringkasan.module.css";

type RoleCan = (p: Permission) => boolean;

const METRICS = [
  { value: "paid_revenue", label: "Omzet lunas", noun: "omzet lunas", format: "money" as const },
  { value: "paid_orders", label: "Order lunas", noun: "order lunas", format: "count" as const },
  { value: "ad_spend", label: "Belanja iklan", noun: "belanja iklan", format: "money" as const },
  { value: "gross_profit", label: "Gross profit", noun: "gross profit", format: "money" as const },
  { value: "roas", label: "ROAS", noun: "ROAS", format: "ratio" as const },
];

/** Metrik yang memuat belanja iklan: ikut parsial bila sinkron Meta tertunda. */
const META_METRICS = new Set<OverviewMetricKey>(["ad_spend", "gross_profit", "roas"]);

const pointValue = (r: OverviewPoint, k: OverviewMetricKey): number | null => {
  if (k === "roas") return r.ad_spend === null ? null : roas(Number(r.paid_revenue), Number(r.ad_spend));
  return r[k] === null ? null : Number(r[k]);
};

function statusInput(data: OverviewResponse, key: OverviewMetricKey): StatusInput {
  return { today: wibDay(data.as_of), usesMeta: META_METRICS.has(key), metaState: data.sources.meta?.status, metaLastSuccessAt: data.sources.meta?.last_success_at ?? null };
}

const PRIORITY_ICON: Record<Priority["kind"], ReactNode> = {
  open_tasks: <Clock size={18} aria-hidden="true" />,
  review_ad: <Megaphone size={18} aria-hidden="true" />,
  source_stale: <Megaphone size={18} aria-hidden="true" />,
  ready_product: <FlaskConical size={18} aria-hidden="true" />,
};

function subtitle(asOf: string): string {
  const d = new Date(asOf).toLocaleDateString("id-ID", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Jakarta" });
  return `${d} · Diperbarui ${fmtTime(asOf)} WIB`;
}

export function RingkasanView({ permissions }: { permissions: Permission[] }) {
  const sp = useSearchParams();
  const { from, to } = readPeriod(sp);
  const url = `/api/v1/overview${qs({ from, to })}`;
  const { data, error, reload } = useApi<OverviewResponse>(url, { revalidateOn: ["order", "payment", "refund", "ad", "target", "decision", "source", "product"] });
  const roleCan: RoleCan = (p) => permissions.includes(p);
  if (!roleCan("overview.read")) {
    return (
      <>
        <PageHeader title="Ringkasan bisnis" />
        <Forbidden what="ringkasan bisnis" />
      </>
    );
  }
  return (
    <>
      <MetaBanner meta={data?.sources.meta} />
      <PageHeader
        title="Ringkasan bisnis"
        sub={data ? subtitle(data.as_of) : undefined}
        actions={
          <>
            <PeriodFilter />
            <ExportButton kind="overview" filters={{ from, to }} disabled={!data} />
          </>
        }
      />
      {error ? (
        <LoadError error={error} onRetry={reload} what="ringkasan bisnis" />
      ) : (
        <Body data={data} from={from} to={to} roleCan={roleCan} reload={reload} />
      )}
    </>
  );
}

function Body({ data, from, to, roleCan, reload }: { data: OverviewResponse | null; from: string; to: string; roleCan: RoleCan; reload: () => void }) {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const [goalOpen, setGoalOpen] = useState(false);
  // Metrik tanpa izin tidak ditawarkan (API mengirim null untuknya).
  const metrics = METRICS.filter((m) => (m.value === "ad_spend" || m.value === "roas" ? roleCan("ads.read") : m.value === "gross_profit" ? roleCan("finance.read") : true));
  const metricKey = metrics.find((m) => m.value === sp.get("metric"))?.value ?? "paid_revenue";
  const metric = metrics.find((m) => m.value === metricKey) ?? (METRICS[0] as (typeof METRICS)[number]);

  const points = useMemo(() => {
    if (!data) return [];
    const k = metricKey as OverviewMetricKey;
    const infos = classifyDays(data.series.map((r) => r.date), statusInput(data, k));
    return buildTrendPoints(
      data.series.map((r) => ({ date: r.date, value: pointValue(r, k) })),
      from,
      to,
      (d) => infos.get(d),
    );
  }, [data, metricKey, from, to]);

  if (!data) {
    return (
      <>
        <div className={styles.kpis}>
          {[0, 1, 2, 3].map((i) => (
            <MetricCardSkeleton key={i} />
          ))}
        </div>
        <div className={styles.layout}>
          <PanelSkeleton height={337} label="Memuat tren" />
          <PanelSkeleton height={337} label="Memuat target" />
          <PanelSkeleton height={280} label="Memuat produk" />
          <PanelSkeleton height={280} label="Memuat prioritas" />
        </div>
      </>
    );
  }

  const inRange = data.series.filter((s) => s.date >= from && s.date <= to);
  const spark = (k: OverviewMetricKey) => inRange.map((s) => pointValue(s, k));
  const sparkInfo = (k: OverviewMetricKey): (PointInfo | undefined)[] => {
    const infos = classifyDays(inRange.map((s) => s.date), statusInput(data, k));
    return inRange.map((s) => infos.get(s.date));
  };
  const kpi = (
    key: OverviewMetricKey,
    label: string,
    hue: string,
    icon: ReactNode,
    opts: { money: boolean; href: string; cost?: boolean; hidden?: boolean; sub?: string },
  ) => {
    const m = data.metrics[key];
    const cur = m.value === null || opts.hidden ? null : Number(m.value);
    const prevRaw = data.previous[key];
    return (
      <MetricCard
        key={key}
        label={label}
        icon={icon}
        hue={hue}
        value={cur === null ? null : opts.money ? rp(cur) : num(cur)}
        sub={opts.sub}
        state={opts.hidden ? "unavailable" : m.state}
        reason={opts.hidden || m.reason === "FORBIDDEN_FIELD" ? "Dibatasi peran" : undefined}
        delta={changePct(cur, prevRaw === null ? null : Number(prevRaw))}
        kind={opts.cost ? "cost" : "benefit"}
        spark={opts.hidden ? undefined : spark(key)}
        sparkInfo={opts.hidden ? undefined : sparkInfo(key)}
        href={opts.href}
      />
    );
  };

  const t = data.target;
  const r = data.metrics.roas.value;
  const roasText = roleCan("ads.read") ? `ROAS ${r === null ? "–" : mult(Number(r))}` : undefined;
  const pendingTask = data.priorities.find((p) => p.kind === "open_tasks");
  const columns: Column<TopProduct>[] = [
    {
      key: "p",
      header: "Produk",
      cell: (p) => (
        <span className={styles.prodName}>
          <ProductCover color={p.color} label={/^\d+/.exec(p.name)?.[0]} src={p.image} alt={p.name} />
          <span>
            <b>{p.name}</b>
            <small>{p.kind}</small>
          </span>
        </span>
      ),
    },
    { key: "u", header: "Terjual", width: "15%", widths: { 900: "13%", 767: "12%" }, cell: (p) => num(p.units) },
    { key: "r", header: "Omzet", width: "24%", widths: { 900: "25%", 767: "27%" }, cell: (p) => <b>{rp(parseMoney(p.paid_revenue) ?? 0)}</b> },
  ];

  return (
    <>
      <div className={styles.kpis}>
        {kpi("paid_revenue", "Omzet lunas", "#09866c", <Wallet size={17} aria-hidden="true" />, { money: true, href: `/data${qs({ status: "paid", from, to })}`, sub: "Nilai barang setelah diskon" })}
        {kpi("paid_orders", "Order lunas", "#447ccc", <ShoppingBag size={17} aria-hidden="true" />, { money: false, href: `/data${qs({ status: "paid", from, to })}` })}
        {kpi("ad_spend", "Belanja iklan", "#ce8323", <Megaphone size={17} aria-hidden="true" />, { money: true, cost: true, href: `/iklan${qs({ from, to })}`, hidden: !roleCan("ads.read"), sub: roasText })}
        {kpi("gross_profit", "Gross profit", "#8062be", <TrendingUp size={17} aria-hidden="true" />, { money: true, href: "/keuangan", hidden: !roleCan("finance.read") })}
      </div>

      <div className={styles.layout}>
        <Panel
          pad
          height="trend"
          title={`Tren ${metric.noun}`}
          className={t ? undefined : styles.wide}
          action={
            <>
              {t && roleCan("finance.read") ? <Button variant="link" href="/target#pnl">PnL harian</Button> : null}
              <MetricPicker
                options={metrics}
                value={metricKey}
                onChange={(v) => {
                  const next = new URLSearchParams(sp.toString());
                  next.set("metric", v);
                  router.replace(`${pathname}?${next.toString()}`, { scroll: false });
                }}
              />
            </>
          }
        >
          <TrendChart points={points} format={metric.format} metricLabel={metric.noun} />
        </Panel>
        {t ? (
          <>
            <GoalCard
              monthLabel={monthLabel(t.month)}
              goal={Number(t.goal)}
              actual={t.actual === null ? null : Number(t.actual)}
              basisLabel={t.basis === "gross_profit" ? "gross profit" : undefined}
              provisional={t.actual_state !== "complete"}
              pct={t.pct}
              canEdit={t.can_edit}
              onEdit={() => setGoalOpen(true)}
            />
            <TargetDialog open={goalOpen} onClose={() => setGoalOpen(false)} target={t} onSaved={reload} />
          </>
        ) : null}

        <Panel title="Produk terlaris" action={<Button variant="link" href="/produk" iconAfter={<ArrowRight size={15} aria-hidden="true" />}>Lihat semua</Button>}>
          <DataTable caption="Produk terlaris" columns={columns} rows={data.top_products} getKey={(p) => p.product_id} getHref={() => "/produk"} empty={undefined} />
        </Panel>

        <Panel pad title="Perlu perhatian" action={data.priorities.length ? <StatusBadge tone="amber">{data.priorities.length}</StatusBadge> : null}>
          <div className={styles.focusList}>
            {data.priorities.map((p) => (
              <PriorityItem key={p.kind} icon={PRIORITY_ICON[p.kind]} tone={p.tone} title={p.title} sub={p.subtitle} href={p.href} />
            ))}
          </div>
          {pendingTask ? (
            <div className={styles.more}>
              <Button variant="link" href="/data?status=pending" iconAfter={<ArrowRight size={15} aria-hidden="true" />}>
                Buka tugas CS
              </Button>
            </div>
          ) : null}
        </Panel>
      </div>
    </>
  );
}
