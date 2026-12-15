"use client";

import { useMemo, useState } from "react";
import { DateFilter, MetricPicker, Panel, TrendChart, buildTrendPoints, type DateRangeOption, type TrendPoint } from "@/components/ui";
import styles from "./gallery.module.css";

export interface SeriesRowAll {
  date: string;
  paid_revenue: number;
  paid_orders: number;
  ad_spend: number;
  operating_profit: number;
}

const METRICS = [
  { value: "paid_revenue", label: "Omzet lunas", format: "money" as const, noun: "omzet lunas" },
  { value: "paid_orders", label: "Order lunas", format: "count" as const, noun: "order lunas" },
  { value: "ad_spend", label: "Belanja iklan", format: "money" as const, noun: "belanja iklan" },
  { value: "operating_profit", label: "Laba operasional", format: "money" as const, noun: "laba operasional" },
];

const RANGES: DateRangeOption[] = [
  { label: "1 – 15 Des 2026", from: "2026-12-01", to: "2026-12-15" },
  { label: "9 – 15 Des 2026", from: "2026-12-09", to: "2026-12-15" },
  { label: "15 Des 2026", from: "2026-12-15", to: "2026-12-15" },
];

export function TrendDemo({ series }: { series: SeriesRowAll[] }) {
  const [metric, setMetric] = useState("paid_revenue");
  const [range, setRange] = useState<DateRangeOption>(RANGES[0] as DateRangeOption);
  const m = METRICS.find((x) => x.value === metric) ?? (METRICS[0] as (typeof METRICS)[number]);
  const points = useMemo(
    () =>
      buildTrendPoints(
        series.map((r) => ({ date: r.date, value: r[metric as keyof SeriesRowAll] as number })),
        range.from,
        range.to,
      ),
    [series, metric, range],
  );

  const gap = useMemo<TrendPoint[]>(() => {
    const base = buildTrendPoints(series.map((r) => ({ date: r.date, value: r.paid_revenue })), "2026-12-01", "2026-12-15");
    return base.map((p, i) => ({ ...p, value: i === 5 || i === 6 || i === 10 ? null : p.value, previousValue: i === 3 ? null : p.previousValue }));
  }, [series]);

  const negative = useMemo<TrendPoint[]>(() => {
    const base = buildTrendPoints(series.map((r) => ({ date: r.date, value: r.operating_profit })), "2026-12-01", "2026-12-15");
    return base.map((p, i) => ({ ...p, value: (p.value ?? 0) - 1_400_000 * (i % 3 === 0 ? 2 : 1), previousValue: (p.previousValue ?? 0) - 1_800_000 }));
  }, [series]);

  return (
    <div className={styles.stack}>
      <div className={styles.toolbar}>
        <DateFilter options={RANGES} value={range} onChange={setRange} />
      </div>
      <Panel pad height="trend" title={`Tren ${m.noun}`} action={<MetricPicker options={METRICS} value={metric} onChange={setMetric} />}>
        <TrendChart points={points} format={m.format} metricLabel={m.noun} />
      </Panel>
      <div className={styles.cols2}>
        <Panel pad title="Data null (garis putus)">
          <TrendChart points={gap} metricLabel="omzet lunas" />
        </Panel>
        <Panel pad title="Nilai negatif (skala bersama)">
          <TrendChart points={negative} metricLabel="laba operasional" />
        </Panel>
      </div>
    </div>
  );
}
