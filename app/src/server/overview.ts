import { ADS_EVAL_RANGE } from "@/domain/ads";
import {
  clampToData,
  dailySeries,
  dayToDate,
  money,
  rangeDays,
  productBreakdown,
  summarize,
  type ResolvedPeriod,
  type Summary,
} from "@/domain/metrics";
import type {
  DataState,
  IntegrationsResponse,
  Metric,
  OverviewMetricKey,
  OverviewPoint,
  OverviewResponse,
  Priority,
} from "@/types/api";
import { adRows, evaluationCounts } from "./ads";
import { ctxCan, type AuthContext } from "./auth";
import { buildEnvelope, DEFAULT_FILTERS, loadContext, type Dataset } from "./dataset";
import { metaHold } from "./meta-hold";
import type { DemoState } from "./demo-state";
import { fmtTime } from "@/domain/format";
import { buildTargetDetail } from "./targets";

const HIDDEN: Metric<string> = { value: null, state: "unavailable", reason: "FORBIDDEN_FIELD" };

function priorities(ctx: AuthContext, ds: Dataset, st: DemoState): Priority[] {
  const out: Priority[] = [];
  const tasks = ds.tasks.length;
  if (tasks > 0 && ctxCan(ctx, "orders.read")) {
    out.push({ kind: "open_tasks", title: `${tasks} tugas CS terbuka`, subtitle: "Tindak lanjuti order tertunda", tone: "amber", href: "/data?status=pending", count: tasks });
  }
  if (ctxCan(ctx, "ads.read")) {
    if (metaHold(ds, st).held) {
      out.push({ kind: "source_stale", title: "Sinkron iklan tertunda", subtitle: "Cek koneksi Meta Ads", tone: "red", href: "/pengaturan" });
    } else {
      // Evaluasi matang hanya untuk 1–15 Des, apa pun periode yang sedang dilihat.
      const rows = adRows(ds, ADS_EVAL_RANGE, false);
      const fatigue = rows.filter((r) => r.evaluation === "fatigue");
      const n = evaluationCounts(rows).fatigue;
      out.push({
        kind: "review_ad",
        title: "Periksa performa iklan",
        subtitle: n > 0 ? `${n} materi perlu ditinjau` : "Lihat performa semua iklan",
        tone: "red",
        href: fatigue[0] ? `/iklan/${fatigue[0].id}` : "/iklan",
        count: n,
      });
    }
  }
  const ready = ds.products.filter((p) => p.status === "Siap");
  if (ready.length > 0) {
    out.push({
      kind: "ready_product",
      title: `${ready.length} produk siap diuji`,
      subtitle: ready[0]!.name,
      tone: "blue",
      href: "/produk",
      count: ready.length,
    });
  }
  return out.slice(0, 3);
}

export async function buildOverview(ctx: AuthContext, p: ResolvedPeriod): Promise<OverviewResponse> {
  const { ds, st } = await loadContext(ctx);
  const finance = ctxCan(ctx, "finance.read");
  const showSpend = ctxCan(ctx, "ads.read");
  const hold = metaHold(ds, st);
  const stale = hold.held;
  const prevRange = p.previous && clampToData(p.previous);
  const cur = summarize(ds.orders, ds.insights, ds.finance, p.range);
  const prev: Summary | null = prevRange ? summarize(ds.orders, ds.insights, ds.finance, prevRange) : null;
  const dep: DataState = stale ? "stale" : "complete";

  const metrics: Record<OverviewMetricKey, Metric<string | number>> = {
    paid_revenue: { value: money(cur.revenue), state: "complete" },
    paid_orders: { value: cur.count, state: "complete" },
    ad_spend: showSpend ? { value: money(cur.spend), state: dep } : HIDDEN,
    gross_profit: finance ? { value: money(cur.gross), state: "complete" } : HIDDEN,
    operating_profit: finance ? { value: money(cur.profit), state: dep } : HIDDEN,
  };
  const previous: OverviewResponse["previous"] = {
    paid_revenue: prev ? money(prev.revenue) : null,
    paid_orders: prev ? prev.count : null,
    ad_spend: prev && showSpend ? money(prev.spend) : null,
    gross_profit: prev && finance ? money(prev.gross) : null,
    operating_profit: prev && finance ? money(prev.profit) : null,
  };

  const seriesRange = { from: (prevRange ?? p.range).from, to: p.range.to };
  const series: OverviewPoint[] = dailySeries(ds.orders, ds.insights, ds.finance, seriesRange).map(({ date, summary: s }) => ({
    date,
    paid_revenue: money(s.revenue),
    paid_orders: s.count,
    gross_profit: finance ? money(s.gross) : null,
    ad_spend: showSpend ? money(s.spend) : null,
    operating_profit: finance ? money(s.profit) : null,
  }));

  const top = productBreakdown(ds.products, ds.ads, ds.orders, ds.insights, p.range)
    .slice(0, 4)
    .map((r) => ({
      product_id: `product-${r.product.id}`,
      name: r.product.name,
      kind: r.product.kind,
      color: r.product.color,
      units: r.units,
      paid_revenue: money(r.revenue),
      spend: showSpend ? money(r.spend) : null,
    }));

  const prevState: DataState =
    !p.previous || !prevRange ? "unavailable" : rangeDays(prevRange) === rangeDays(p.previous) ? "complete" : "incomplete";

  return {
    ...buildEnvelope(ctx, ds, st, { from: p.from, to: p.to, compare: p.compare }),
    metrics,
    previous,
    series,
    // CS tidak punya targets.read: kartu target disembunyikan (null).
    target: ctxCan(ctx, "targets.read") ? buildTargetDetail(ctx, ds, st) : null,
    top_products: top,
    priorities: priorities(ctx, ds, st),
    recommendations: { enabled: !stale, reasons: hold.reasons },
    previous_range: p.previous ? { from: dayToDate(p.previous.from), to: dayToDate(p.previous.to), state: prevState } : null,
  };
}

export async function buildIntegrations(ctx: AuthContext): Promise<IntegrationsResponse> {
  const { ds, st } = await loadContext(ctx);
  const env = buildEnvelope(ctx, ds, st, DEFAULT_FILTERS);
  const s = env.sources;
  const meta = s.meta;
  return {
    ...env,
    integrations: [
      { key: "scalev", name: "Scalev", status: s.scalev.status, last_success_at: s.scalev.last_success_at, simulated: true, message: "Adaptor simulasi untuk order dan pembayaran. Tidak ada permintaan ke akun asli." },
      {
        key: "meta",
        name: "Meta Ads",
        status: meta.status,
        last_success_at: meta.last_success_at,
        simulated: true,
        message:
          meta.status === "stale"
            ? meta.last_success_at
              ? `Sinkron terakhir ${fmtTime(meta.last_success_at)} WIB. Saran iklan ditahan dan laba bersifat sementara.`
              : "Sinkron Meta belum lengkap. Saran iklan ditahan dan laba bersifat sementara."
            : meta.status === "error"
              ? "Akses Meta gagal atau dicabut. Saran iklan ditahan dan laba bersifat sementara. Validasi ulang akses di server."
              : "Adaptor simulasi baca saja. Belum divalidasi ke akun Meta asli.",
      },
      { key: "woowa", name: "WooWa Eco", status: s.woowa.status, last_success_at: s.woowa.last_success_at, simulated: true, message: "Adaptor simulasi. Pengiriman pesan nonaktif." },
    ],
  };
}
