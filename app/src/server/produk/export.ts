import { defaultPeriod } from "@/domain/metrics";
import { z } from "zod";
import { CSV_BOM, toCsv, type CsvCell } from "@/domain/csv";
import { tabMatches } from "@/domain/produk";
import { PRODUCT_TABS, type ProductRow } from "@/types/produk";
import type { Metric } from "@/types/api";
import { auditBestEffort } from "../audit";
import { ctxCan, errorJson, guardStoreInput, type AuthContext } from "../auth";
import { parseBody, parsePeriod } from "../params";
import { buildProductRow, loadProduk, ownerNames, productCostFacts, productEconomyFacts, productFacts } from "./context";
import { getExperiments } from "./experiments";
import type { ExperimentListResponse } from "@/types/produk";

const bodySchema = z.object({ store_id: z.string().optional(), filters: z.record(z.string(), z.unknown()).default({}) });
const clean = (s: string) => s.replace(/[\r\n;"\t]+/g, " ");

/** Nilai metrik atau kosong, ditambah penjelasan kondisi supaya nol, null, sementara dan tanpa izin tidak tertukar (F16). */
function cell(m: Metric<string>): CsvCell {
  return m.value === null ? null : Number(m.value);
}
function note(label: string, m: Metric<string>): string | null {
  if (m.state === "complete") return null;
  const why: Record<string, string> = { FORBIDDEN_FIELD: "tanpa izin", META_STALE: "sementara (Meta tertunda)", NO_ORDERS: "belum ada order", NOT_STARTED: "belum dimulai", NO_AD_LINKED: "belum dikaitkan ke iklan" };
  return `${label}: ${why[m.reason ?? ""] ?? m.state}`;
}

function csvResponse(kind: string, from: string, to: string, head: string[], rows: CsvCell[][], count: number): Response {
  const csv = CSV_BOM + head.join("\r\n") + "\r\n" + toCsv(rows);
  return new Response(csv, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="NgajiGaes-simulasi-${kind}-${from}_${to}.csv"`,
      "Cache-Control": "private, no-store",
      "X-Export-Rows": String(count),
    },
  });
}

async function audited(ctx: AuthContext, kind: string, from: string, to: string, rows: number): Promise<void> {
  await auditBestEffort({ action: "export.create", entity: "export", entityId: kind, storeUuid: ctx.storeUuid, actorId: ctx.storeUuid ? ctx.user.id : null, after: { kind, from, to, rows } });
}

/** POST /api/v1/products/export. Cakupan dan penyamaran identik dengan GET /products. */
export async function exportProducts(ctx: AuthContext, req: Request): Promise<Response> {
  const body = await parseBody(req, bodySchema);
  if (!body.ok) return body.response;
  const wrong = await guardStoreInput(ctx, { store_id: body.value.store_id, ...body.value.filters }, "exports.products");
  if (wrong) return wrong;
  if (!ctxCan(ctx, "products.read")) return errorJson(403, "FORBIDDEN", "Anda tidak memiliki akses ke data ini.");
  const period = parsePeriod(body.value.filters);
  if (!period.ok) return period.response;
  const tab = z.enum(PRODUCT_TABS).safeParse(body.value.filters.tab ?? "all");
  if (!tab.success) return errorJson(422, "VALIDATION", "tab tidak dikenal.");
  const p = await loadProduk(ctx);
  const names = await ownerNames(p);
  const facts = productFacts(p, period.value.range);
  const costs = await productCostFacts(p, period.value.range);
  const economy = await productEconomyFacts(p, period.value.range);
  const rows: ProductRow[] = p.metas
    .filter((m) => p.visible.has(m.index))
    .map((m) => buildProductRow(p, m, facts.get(m.index), names, costs, economy))
    .filter((r) => tabMatches(tab.data, r.stage, r.testing));
  const { from, to } = period.value;
  const head = [
    `# Cakupan: produk ${from} s.d. ${to}, tab ${tab.data} · toko ${ctx.storeId}`,
    `# Waktu data: ${p.now}`,
    `# Status Meta: ${p.metaHeld ? "tertunda" : "normal"}`,
    `# Data simulasi: ${ctx.simulation ? "ya" : "tidak"}`,
  ].map(clean);
  const out: CsvCell[][] = [
    ["ID", "SKU", "Produk", "Format", "Status jual", "Kesiapan", "Eksperimen berjalan", "Bundel", "Harga", "HPP", "Unit terjual", "Omzet lunas", "Belanja", "Kontribusi", "PIC", "Catatan data"],
    ...rows.map((r) => [
      r.id, r.sku, r.name, r.kind, r.stage, r.readiness, r.open_experiments, r.is_bundle ? "ya" : "tidak", Number(r.price), cell(r.unit_cost), r.units, Number(r.paid_revenue), cell(r.spend), cell(r.contribution), r.owner?.name ?? null,
      [note("HPP", r.unit_cost), note("Belanja", r.spend), note("Kontribusi", r.contribution)].filter(Boolean).join("; ") || null,
    ]),
  ];
  await audited(ctx, "products", from, to, rows.length);
  return csvResponse("produk", from, to, head, out, rows.length);
}

/** POST /api/v1/experiments/export. Memakai pembangun daftar yang sama dengan GET /experiments. */
export async function exportExperiments(ctx: AuthContext, req: Request): Promise<Response> {
  const body = await parseBody(req, bodySchema);
  if (!body.ok) return body.response;
  const wrong = await guardStoreInput(ctx, { store_id: body.value.store_id, ...body.value.filters }, "exports.experiments");
  if (wrong) return wrong;
  if (!ctxCan(ctx, "experiments.read")) return errorJson(403, "FORBIDDEN", "Anda tidak memiliki akses ke data ini.");
  const f = body.value.filters;
  const url = new URL("http://local/api/v1/experiments");
  if (typeof f.status === "string") url.searchParams.set("status", f.status);
  if (typeof f.product === "string") url.searchParams.set("product", f.product);
  const res = await getExperiments(ctx, url);
  if (!res.ok) return res;
  const list = (await res.json()) as ExperimentListResponse;
  const head = [`# Cakupan: eksperimen · toko ${ctx.storeId}`, `# Waktu data: ${list.as_of}`, `# Data simulasi: ${list.simulation ? "ya" : "tidak"}`].map(clean);
  const out: CsvCell[][] = [
    ["ID", "Judul", "Produk", "Jenis", "Status", "Mulai", "Selesai", "Pagu", "Belanja materi", "Keputusan", "PIC", "Tinjauan", "Catatan data"],
    ...list.rows.map((r) => [r.id, r.title, r.product_name, r.kind, r.status, r.starts_on, r.ends_on, Number(r.spend_cap), cell(r.spent), r.verdict, r.owner?.name ?? null, r.review_on, note("Belanja", r.spent)]),
  ];
  const { from, to } = defaultPeriod();
  await audited(ctx, "experiments", from, to, list.rows.length);
  return csvResponse("eksperimen", from, to, head, out, list.rows.length);
}
