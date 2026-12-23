import { z } from "zod";
import { CSV_BOM, toCsv, type CsvCell } from "@/domain/csv";
import { roas } from "@/domain/finance";
import { auditBestEffort } from "./audit";
import { exportPermissions } from "@/domain/permissions";
import { ctxCan, errorJson, guardStoreInput, type AuthContext } from "./auth";
import { buildAdsInsights } from "./ads";
import { buildEnvelope, loadContext } from "./dataset";
import { buildFinance } from "./finance/report";
import { getFinanceSource } from "./finance/source";
import { buildOutsideAds } from "./outside-ads";
import { buildOverview } from "./overview";
import { parseOrderQuery, selectOrders } from "./orders";
import { parseBody, parsePeriod } from "./params";
import type { Envelope, PurchaseValueStatus } from "@/types/api";

const bodySchema = z.object({
  kind: z.enum(["orders", "ads", "overview", "finance", "outside"]),
  /** Tidak dipakai (toko = toko sesi); bila diisi dan berbeda ditolak 403 dan dicatat. */
  store_id: z.string().optional(),
  filters: z.record(z.string(), z.unknown()).default({}),
});

// Baris meta harus tetap satu sel: buang pemisah, kutip dan baris baru agar teks pengguna (q) tidak jadi sel rumus.
const clean = (s: string) => s.replace(/[\r\n;"\t]+/g, " ");

const unvalidatedNote = (status: PurchaseValueStatus): string[] => (status === "unvalidated" ? ["# Nilai pembelian Meta: belum tervalidasi di akun asli"] : []);

function metaRows(env: Envelope, scope: string): string[] {
  const meta = env.sources.meta;
  return [
    `# Cakupan: ${clean(scope)} · toko ${env.scope.store_id}`,
    `# Revisi: ${env.revision}`,
    `# Waktu data: ${env.as_of}`,
    `# Status Meta: ${meta.status === "stale" ? "tertunda" : "normal"}`,
    `# Data simulasi: ${env.simulation ? "ya" : "tidak"}`,
  ];
}

const statusLabel = { paid: "Lunas", pending: "Menunggu", refunded: "Refund", cancelled: "Batal" } as const;
const num = (s: string | null): CsvCell => (s === null ? null : Number(s));

/** Ekspor CSV. Cakupan dan penyamaran identik dengan endpoint daftar karena memakai builder yang sama. */
export async function exportCsv(session: AuthContext, req: Request): Promise<Response> {
  const ctx: AuthContext = { ...session, permissions: exportPermissions(session.user.roles, session.permissions) };
  const body = await parseBody(req, bodySchema);
  if (!body.ok) return body.response;
  const { kind, filters } = body.value;
  const wrongStore = await guardStoreInput(ctx, { store_id: body.value.store_id, ...filters }, "exports");
  if (wrongStore) return wrongStore;
  const needed = { orders: "orders.read", ads: "ads.read", overview: "overview.read", finance: "finance.read", outside: "ads.read" } as const;
  if (!ctxCan(ctx, needed[kind])) return errorJson(403, "FORBIDDEN", "Anda tidak memiliki akses ke data ini.");

  let from: string;
  let to: string;
  let scope: string;
  let rows: CsvCell[][];
  let dataRows: number;
  let head: string[];

  if (kind === "orders") {
    const q = parseOrderQuery(filters);
    if (!q.ok) return q.response;
    const { ds, st } = await loadContext(ctx);
    const sel = selectOrders(ctx, ds, q.value.filter);
    const env = buildEnvelope(ctx, ds, st, { from: q.value.period.from, to: q.value.period.to, ...q.value.echo });
    ({ from, to } = q.value.period);
    scope = `order ${from} s.d. ${to}, ${Object.entries(q.value.echo).map(([k, v]) => `${k}=${v}`).join(", ")}`;
    head = metaRows(env, scope);
    const orderRows = sel.toRows(sel.list);
    dataRows = orderRows.length;
    rows = [
      ["ID order", "Tanggal", "Status", "Produk", "Nilai", "Kontak", "ID iklan"],
      ...orderRows.map((r) => [r.id, r.date, statusLabel[r.status], r.product_name, Number(r.amount), r.contact_label, r.ad_id]),
    ];
  } else if (kind === "ads") {
    const p = parsePeriod(filters);
    if (!p.ok) return p.response;
    const res = await buildAdsInsights(ctx, p.value);
    ({ from, to } = p.value);
    scope = `iklan ${from} s.d. ${to}`;
    head = [...metaRows(res, scope), ...unvalidatedNote(res.purchase_value_status)];
    dataRows = res.rows.length;
    rows = [
      ["ID iklan", "Iklan", "Kampanye", "Produk", "Belanja", "Impresi", "Klik tautan", "CTR (%)", "CPC", "CPM", "Frekuensi", "Order lunas", "Omzet teratribusi", "CPA", "ROAS", "Evaluasi", "Pembelian (menurut Meta)", "Nilai pembelian (menurut Meta)", "ROAS Meta", "CPA Meta", "Estimasi profit Meta"],
      ...res.rows.map((r) => [
        r.id, r.name, r.campaign, r.product_name, Number(r.spend), r.impressions, r.link_clicks,
        r.ctr === null ? null : Number(r.ctr.toFixed(2)), num(r.cpc), num(r.cpm), r.frequency,
        r.paid_orders, Number(r.attributed_revenue), num(r.cpa), r.roas === null ? null : Number(r.roas.toFixed(2)), r.evaluation,
        r.meta.purchases, num(r.meta.purchase_value), r.meta.roas === null ? null : Number(r.meta.roas.toFixed(2)), num(r.meta.cpa), num(r.meta.profit),
      ]),
    ];
  } else if (kind === "outside") {
    const p = parsePeriod(filters);
    if (!p.ok) return p.response;
    const res = await buildOutsideAds(ctx, p.value);
    ({ from, to } = p.value);
    scope = `di luar iklan ${from} s.d. ${to}`;
    head = [...metaRows(res, scope), ...unvalidatedNote(res.purchase_value_status)];
    dataRows = res.days.length;
    const state = { complete: "lengkap", pending: "Meta tertunda", unavailable: "nilai pembelian belum tersedia" } as const;
    rows = [
      ["Tanggal", "Omzet lunas", "Nilai pembelian (menurut Meta)", "Sisa omzet organik & lainnya", "Status", "Catatan"],
      ...res.days.map((d) => [d.date, Number(d.revenue), num(d.ad_purchase_value), num(d.rest), state[d.state], d.over ? "Meta mengklaim lebih dari uang masuk" : null]),
      [`Total ${res.totals.days_counted} dari ${res.totals.days_total} hari`, num(res.totals.revenue), num(res.totals.ad_purchase_value), num(res.totals.rest)],
    ];
  } else if (kind === "finance") {
    const p = parsePeriod(filters);
    if (!p.ok) return p.response;
    const res = await buildFinance(ctx, p.value);
    const list = await getFinanceSource().expenses(ctx, { from: p.value.from, to: p.value.to, costClass: null, offset: 0, limit: 5000 });
    ({ from, to } = p.value);
    scope = `keuangan ${from} s.d. ${to}`;
    head = [...metaRows(res, scope), `# Laba sementara: ${res.statement.provisional ? "ya" : "tidak"}`];
    dataRows = res.statement.lines.length + list.rows.length;
    rows = [
      ["Baris laporan", "Jumlah (Rp, tanpa tanda)", "Jenis", "Status", "Alasan"],
      ...res.statement.lines.map((l) => [l.label, num(l.amount), l.kind === "minus" ? "pengurang" : l.kind === "subtotal" ? "subtotal" : "pemasukan", l.state, l.reason ?? null]),
      ...res.statement.causes.map((c) => [`Penyebab sementara: ${c.label}`, null, null, null, c.code]),
      [],
      ["Gross profit (omzet lunas − belanja Meta)", num(res.gross.profit), "subtotal", res.gross.state],
      ["ROAS", res.gross.roas === null ? null : Number(res.gross.roas.toFixed(2)), "rasio", res.gross.state],
      ["Fee payment gateway dan Scalev", num(res.gross.fee), "pengurang", res.gross.fee_state],
      ["Gross profit setelah fee", num(res.gross.profit_after_fee), "subtotal", res.gross.fee_state],
      [],
      ["Tanggal", "Kategori", "Jenis biaya", "Jumlah", "Sumber", "Referensi", "Order", "Dibatalkan"],
      ...list.rows.map((e) => [e.booked_on, e.category, e.cost_class === "variable" ? "variabel" : "operasional", e.amount, e.source, e.external_ref ?? e.evidence_ref, e.order_ref, e.voided ? "ya" : "tidak"]),
    ];
  } else {
    const p = parsePeriod(filters);
    if (!p.ok) return p.response;
    const res = await buildOverview(ctx, p.value);
    ({ from, to } = p.value);
    scope = `ringkasan ${from} s.d. ${to}, pembanding ${p.value.compare}`;
    head = metaRows(res, scope);
    dataRows = res.series.length;
    const m = res.metrics;
    const label: Record<string, string> = { paid_revenue: "Omzet lunas", paid_orders: "Order lunas", ad_spend: "Belanja iklan", gross_profit: "Gross profit", roas: "ROAS", operating_profit: "Laba operasional" };
    const ratio = (v: string | number | null): CsvCell => (v === null ? null : Number(Number(v).toFixed(2)));
    rows = [
      ["Metrik", "Periode ini", "Periode sebelumnya", "Status"],
      ...(Object.keys(label) as (keyof typeof m)[]).map((k) => {
        const cell = k === "roas" ? ratio : (v: string | number | null): CsvCell => (v === null ? null : Number(v));
        return [label[k]!, cell(m[k].value), cell(res.previous[k]), m[k].state + (m[k].reason ? `:${m[k].reason}` : "")];
      }),
      [],
      ["Tanggal", "Omzet lunas", "Order lunas", "Belanja iklan", "Gross profit", "ROAS", "Laba operasional"],
      ...res.series.map((s) => [s.date, Number(s.paid_revenue), s.paid_orders, num(s.ad_spend), num(s.gross_profit), s.ad_spend === null ? null : ratio(roas(Number(s.paid_revenue), Number(s.ad_spend))), num(s.operating_profit)]),
    ];
  }

  await auditBestEffort({
    action: "export.create",
    entity: "export",
    entityId: kind,
    storeUuid: ctx.storeUuid,
    actorId: ctx.storeUuid ? ctx.user.id : null,
    after: { kind, from, to, rows: dataRows },
  });
  const csv = CSV_BOM + head.join("\r\n") + "\r\n" + toCsv(rows);
  return new Response(csv, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="NgajiGaes-simulasi-${kind}-${from}_${to}.csv"`,
      "Cache-Control": "private, no-store",
      "X-Export-Rows": String(dataRows),
    },
  });
}
