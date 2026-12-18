"use client";

import { useMemo } from "react";
import { Panel, TrendChart, buildTrendPoints } from "@/components/ui";
import { classifyDays, wibDay } from "@/domain/data-status";
import type { AdsInsightsResponse } from "@/types/api";

/**
 * Grafik belanja harian Meta (F16). Hari berjalan ditandai sementara; hari yang laporan Meta-nya belum masuk atau sinkronnya
 * tertunda ditandai parsial. Penanda berupa pola garis, penanda hollow, pita latar dan teks, tidak hanya warna.
 */
export function DailySpend({ data, from, to, className }: { data: AdsInsightsResponse; from: string; to: string; className?: string }) {
  const daily = data.daily;
  const sync = data.sync;
  const points = useMemo(() => {
    if (!daily) return [];
    const infos = classifyDays(daily.map((d) => d.date), {
      today: wibDay(data.as_of),
      usesMeta: true,
      metaState: data.sources.meta?.status,
      metaLastSuccessAt: data.sources.meta?.last_success_at ?? null,
      missingDays: sync?.daily.missing_days,
      todayPartial: sync?.daily.today_partial,
    });
    return buildTrendPoints(daily.map((d) => ({ date: d.date, value: Number(d.spend) })), from, to, (d) => infos.get(d));
  }, [daily, data.as_of, data.sources.meta, sync, from, to]);
  if (!daily) return null;
  return (
    <Panel title="Belanja harian Meta" pad className={className} aria-label="Belanja harian Meta">
      <TrendChart points={points} format="money" metricLabel="belanja iklan" />
    </Panel>
  );
}
