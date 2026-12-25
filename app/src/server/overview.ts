import {
  clampToData,
  dailySeries,
  dayToDate,
  money,
  rangeDays,
  productBreakdown,
  summarize,
  type ResolvedPeriod,
  type Summary, defaultPeriod } from "@/domain/metrics";
import type {
  DataState,
  IntegrationsResponse,
  Metric,
  OverviewMetricKey,
  OverviewPoint,
  OverviewResponse,
  Priority,
} from "@/types/api";
import { roas } from "@/domain/finance";
import { computeSuggestions } from "./saran";
import { ctxCan, type AuthContext } from "./auth";
import { buildEnvelope, loadContext, type Dataset } from "./dataset";
import { metaHold } from "./meta-hold";
import { getEnv } from "./env";
import { inboundOpen } from "./woowa/inbound";
import { woowaSendUnlocked } from "./woowa/locked";
import type { DemoState } from "./demo-state";
import { fmtTime } from "@/domain/format";
import { adSpendStateOf, overviewProfit } from "./finance/report";
import { buildTargetDetail } from "./targets";

const ATTENTION = new Set(['budget_exhausted', 'loss_limit', 'hold_scale', 'reduce', 'fatigue']);
const HIDDEN: Metric<string> = { value: null, state: "unavailable", reason: "FORBIDDEN_FIELD" };

async function priorities(ctx: AuthContext, ds: Dataset, st: DemoState): Promise<Priority[]> {
  const out: Priority[] = [];
  const tasks = ds.tasks.length;
  if (tasks > 0 && ctxCan(ctx, "orders.read")) {
    out.push({ kind: "open_tasks", title: `${tasks} tugas CS terbuka`, subtitle: "Tindak lanjuti order tertunda", tone: "amber", href: "/data?status=pending", count: tasks });
  }
  if (ctxCan(ctx, "ads.read")) {
    if (metaHold(ds, st).held) {
      out.push({ kind: "source_stale", title: "Sinkron iklan tertunda", subtitle: "Cek koneksi Meta Ads", tone: "red", href: "/pengaturan" });
    } else {
      // Saran mesin P7 (PRD 17): yang perlu tindakan = pagu habis, batas rugi, tahan scale, turunkan dan fatigue.
      const run = await computeSuggestions(ctx, ds, st);
      const attention = run.items
        .filter((x) => ATTENTION.has(x.suggestion.action))
        .sort((a, b) => a.suggestion.priority - b.suggestion.priority || Number(b.suggestion.current?.spend ?? 0) - Number(a.suggestion.current?.spend ?? 0));
      const n = attention.length;
      const first = attention[0];
      out.push({
        kind: "review_ad",
        title: "Periksa performa iklan",
        subtitle: n > 0 ? `${n} iklan perlu ditinjau: ${first!.suggestion.title.toLowerCase()}` : "Tidak ada peringatan; lihat performa semua iklan",
        tone: "red",
        href: first ? `/iklan/${first.suggestion.ad_id}` : "/iklan",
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
  // Laba dari laporan keuangan (biaya tercatat, HPP berversi, refund menurut tanggal): satu sumber dengan /finance.
  const fin = finance ? await overviewProfit(ctx, ds, st, p.range, prevRange) : null;
  const stateOf = (s: { lines: { key: string; state: DataState }[] }, key: string): DataState => s.lines.find((l) => l.key === key)?.state ?? "complete";
  const lineOf = (s: { lines: { key: string; amount: number | null }[] } | null, key: string): number | null => s?.lines.find((l) => l.key === key)?.amount ?? null;

  // Belanja yang belum pernah tersinkron tampil kosong, bukan Rp0.
  const noSpend = adSpendStateOf(ds, st) === "unavailable";
  const held = (state: DataState): DataState => (stale && state === "complete" ? "stale" : state);
  const gp = fin?.cur.gross.profit ?? null;
  const curRoas = noSpend ? null : roas(cur.revenue, cur.spend);

  const metrics: Record<OverviewMetricKey, Metric<string | number>> = {
    paid_revenue: { value: money(cur.revenue), state: "complete" },
    paid_orders: { value: cur.count, state: "complete" },
    ad_spend: !showSpend ? HIDDEN : noSpend ? { value: null, state: "unavailable", reason: "META_UNAVAILABLE" } : { value: money(cur.spend), state: dep },
    gross_profit: !fin ? HIDDEN : gp === null ? { value: null, state: "unavailable", reason: "META_UNAVAILABLE" } : { value: money(gp), state: held(fin.cur.gross.state) },
    roas: !showSpend ? HIDDEN : curRoas === null ? { value: null, state: noSpend ? "unavailable" : dep } : { value: curRoas, state: dep },
    operating_profit: fin ? { value: money(lineOf(fin.cur, "operating_profit") ?? 0), state: stateOf(fin.cur, "operating_profit") } : HIDDEN,
  };
  const previous: OverviewResponse["previous"] = {
    paid_revenue: prev ? money(prev.revenue) : null,
    paid_orders: prev ? prev.count : null,
    ad_spend: prev && showSpend && !noSpend ? money(prev.spend) : null,
    gross_profit: fin?.prev && fin.prev.gross.profit !== null ? money(fin.prev.gross.profit) : null,
    roas: prev && showSpend && !noSpend ? roas(prev.revenue, prev.spend) : null,
    operating_profit: fin?.prev ? money(lineOf(fin.prev, "operating_profit") ?? 0) : null,
  };

  const seriesRange = { from: (prevRange ?? p.range).from, to: p.range.to };
  const series: OverviewPoint[] = dailySeries(ds.orders, ds.insights, ds.finance, seriesRange).map(({ date, summary: s }) => ({
    date,
    paid_revenue: money(s.revenue),
    paid_orders: s.count,
    gross_profit: fin?.perDay.get(date)?.gross != null ? money(fin.perDay.get(date)!.gross!) : null,
    ad_spend: showSpend ? money(s.spend) : null,
    operating_profit: fin ? money(fin.perDay.get(date)?.profit ?? 0) : null,
  }));

  const top = productBreakdown(ds.products, ds.ads, ds.orders, ds.insights, p.range)
    .slice(0, 4)
    .map((r) => ({
      product_id: `product-${r.product.id}`,
      name: r.product.name,
      kind: r.product.kind,
      color: r.product.color,
      ...(r.product.image ? { image: r.product.image } : {}),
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
    target: ctxCan(ctx, "targets.read") ? await buildTargetDetail(ctx, ds, st) : null,
    top_products: top,
    priorities: await priorities(ctx, ds, st),
    recommendations: { enabled: !stale, reasons: hold.reasons },
    previous_range: p.previous ? { from: dayToDate(p.previous.from), to: dayToDate(p.previous.to), state: prevState } : null,
  };
}

export async function buildIntegrations(ctx: AuthContext): Promise<IntegrationsResponse> {
  const { ds, st } = await loadContext(ctx);
  const env = buildEnvelope(ctx, ds, st, defaultPeriod());
  const s = env.sources;
  const meta = s.meta;
  const sim = env.simulation;
  const server = getEnv();
  const woowaBacaSaja = server.mode !== "demo" && !woowaSendUnlocked(server) && inboundOpen();
  return {
    ...env,
    integrations: [
      { key: "scalev", name: "Scalev", status: s.scalev.status, last_success_at: s.scalev.last_success_at, simulated: sim, message: sim ? "Adaptor simulasi untuk order dan pembayaran. Tidak ada permintaan ke akun asli." : "Order dan pembayaran dari Scalev." },
      {
        key: "meta",
        name: "Meta Ads",
        status: meta.status,
        last_success_at: meta.last_success_at,
        simulated: sim,
        message:
          meta.status === "stale"
            ? meta.last_success_at
              ? `Sinkron terakhir ${fmtTime(meta.last_success_at)} WIB. Saran iklan ditahan dan laba bersifat sementara.`
              : "Sinkron Meta belum lengkap. Saran iklan ditahan dan laba bersifat sementara."
            : meta.status === "error"
              ? "Akses Meta gagal atau dicabut. Saran iklan ditahan dan laba bersifat sementara. Validasi ulang akses di server."
              : sim
                ? "Adaptor simulasi baca saja. Belum divalidasi ke akun Meta asli."
                : "Baca saja dari Meta Ads.",
      },
      { key: "woowa", name: "WooWa Eco", status: s.woowa.status, last_success_at: s.woowa.last_success_at, simulated: sim, message: sim ? "Adaptor simulasi. Pengiriman pesan nonaktif." : "Pesan dan balasan WhatsApp.", read_only: woowaBacaSaja },
    ],
  };
}
