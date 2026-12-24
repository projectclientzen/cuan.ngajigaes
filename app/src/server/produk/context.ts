// Konteks bersama builder produk dan eksperimen: dataset terpotong cakupan, metadata dari store, pagu dan hari ini.
import { costOnDate } from "@/domain/finance";
import { netProductEconomy, type ProductEconomy } from "@/domain/produk-ekonomi";
import { wibDate, toWibIso, money, productBreakdown, clampToData, dayToDate, type DayRange } from "@/domain/metrics";
import {
  isOpen,
  parseProductId,
  productApiId,
  stageOf,
  type ExperimentRecord,
  type ProductMeta,
} from "@/domain/produk";
import type { Metric, Money } from "@/types/api";
import type { ProductRow, UserRef } from "@/types/produk";
import { ctxCan, type AuthContext } from "../auth";
import { getClock, loadContext, type Dataset } from "../dataset";
import type { DemoState } from "../demo-state";
import { getFinanceSource, type CostVersion, type ProductCostFacts } from "../finance/source";
import { metaHold } from "../meta-hold";
import { currentMonth } from "../month";
import { getPlanStore } from "../plans";
import { getProdukStore, type ProdukStore, type StoreRef } from "./store";

export interface ProdukContext {
  ctx: AuthContext;
  ds: Dataset;
  st: DemoState;
  store: ProdukStore;
  ref: StoreRef;
  /** Seluruh produk toko (tanpa potong cakupan); gunakan `visible` untuk keputusan akses. */
  metas: ProductMeta[];
  experiments: ExperimentRecord[];
  /** Indeks produk yang boleh dilihat akun ini. */
  visible: Set<number>;
  /** Pagu dana tes bulan berjalan dari rencana bulanan keuangan (rupiah). 0 bila belum diatur. */
  budget: number;
  /** Asal angka `budget`: pagu dana tes, pagu iklan sebagai cadangan, atau belum diatur. */
  budgetSource: "test_limit" | "spend_limit" | "none";
  /** Data Meta tertunda, parsial atau akses gagal: saran dan kesimpulan lolos ditahan, belanja ditandai sementara. */
  metaHeld: boolean;
  /** Alasan penahan dari yang paling relevan (META_STALE, META_PARTIAL, META_ACCESS_ERROR, ...). Kosong bila tidak ditahan. */
  metaReasons: string[];
  today: string;
  now: string;
}

/** Indeks produk yang terlihat: seluruh toko, atau hanya yang di-grant (kontak PIC saja tidak memberi akses katalog). */
export function visibleIndexes(ctx: AuthContext, metas: readonly Pick<ProductMeta, "index" | "key">[]): Set<number> {
  const g = ctx.grants;
  if (g.products === null && !g.assignedOnly) return new Set(metas.map((m) => m.index));
  if (g.productKeys) return new Set(metas.filter((m) => g.productKeys!.includes(m.key)).map((m) => m.index));
  const all = metas.map((m) => m.index);
  return new Set((g.products ?? []).map((p) => parseProductId(p)).filter((n): n is number => n !== null && all.includes(n)));
}

export const isRestricted = (ctx: AuthContext): boolean => ctx.grants.products !== null || ctx.grants.assignedOnly;

export async function loadProduk(ctx: AuthContext): Promise<ProdukContext> {
  const store = getProdukStore();
  const ref: StoreRef = { code: ctx.storeId, uuid: ctx.storeUuid };
  const [{ ds, st }, metas, experiments] = await Promise.all([loadContext(ctx), store.listProducts(ref), store.listExperiments(ref)]);
  const clock = getClock().now();
  // Pagu dana tes = rencana bulanan keuangan (monthly_plans): test_limit; bila kosong, pagu iklan bulan itu. Tanpa rencana = 0.
  const plan = (await getPlanStore(ctx).history(ctx, currentMonth(clock).id))[0] ?? null;
  const budgetSource = plan?.testLimit != null ? "test_limit" : plan?.spendLimit != null ? "spend_limit" : "none";
  const budget = plan?.testLimit ?? plan?.spendLimit ?? 0;
  const hold = metaHold(ds, st);
  return {
    ctx, ds, st, store, ref, metas, experiments,
    visible: visibleIndexes(ctx, metas),
    budget, budgetSource,
    metaHeld: hold.held, metaReasons: hold.reasons,
    today: wibDate(clock), now: toWibIso(clock),
  };
}

/** Alasan yang ditampilkan pada metrik sementara: yang pertama dari penahan Meta. */
export const metaReason = (p: Pick<ProdukContext, "metaReasons">): string => p.metaReasons[0] ?? "META_STALE";

/**
 * HPP berversi dari keuangan per indeks produk untuk rentang. null = peran tanpa finance.read (tidak ada kueri sama sekali,
 * jadi nilai HPP tidak ikut ke respons, cache atau ekspor).
 */
export async function productCostFacts(p: ProdukContext, range: DayRange): Promise<Map<number, ProductCostFacts> | null> {
  if (!ctxCan(p.ctx, "finance.read")) return null;
  const c = clampToData(range);
  // Rentang kosong (di luar jendela data) tetap mengembalikan riwayat versi dengan nilai barang terjual nol.
  return getFinanceSource().productCosts(p.ctx, dayToDate(c ? c.from : 1), dayToDate(c ? c.to : 0));
}

/**
 * Penjualan bersih dan biaya variabel nyata per produk dari keuangan (A4). null = peran tanpa finance.read (tidak ada kueri).
 * Refund menurut tanggal konfirmasi; biaya variabel dari tabel biaya keuangan, bukan laju fee fixture.
 */
export async function productEconomyFacts(p: ProdukContext, range: DayRange): Promise<ProductEconomy | null> {
  if (!ctxCan(p.ctx, "finance.read")) return null;
  const c = clampToData(range);
  return getFinanceSource().productEconomy(p.ctx, dayToDate(c ? c.from : 1), dayToDate(c ? c.to : 0));
}

const COST_MISSING: Metric<Money> = { value: null, state: "unavailable", reason: "COST_MISSING" };
const FEE_MISSING: Metric<Money> = { value: null, state: "unavailable", reason: "FEE_MISSING" };

/** HPP berlaku hari ini: versi terpilih, atau "belum diisi" (null) yang berbeda dari nol yang dikonfirmasi. */
export function currentCost(versions: readonly CostVersion[], today: string): CostVersion | null {
  return costOnDate(versions, today);
}

export function unitCostMetric(versions: readonly CostVersion[] | undefined, today: string): Metric<Money> {
  const v = costOnDate(versions ?? [], today);
  return v ? { value: money(v.unit_cost), state: "complete" } : COST_MISSING;
}

const HIDDEN: Metric<Money> = { value: null, state: "unavailable", reason: "FORBIDDEN_FIELD" };

export interface ProductFacts {
  units: number;
  revenue: number;
  spend: number;
}

/** Omzet, unit dan belanja per indeks produk pada rentang (dihitung dari dataset yang sudah terpotong cakupan). */
export function productFacts(p: ProdukContext, range: DayRange): Map<number, ProductFacts> {
  return new Map(productBreakdown(p.ds.products, p.ds.ads, p.ds.orders, p.ds.insights, range).map((r) => [r.product.id, { units: r.units, revenue: r.revenue, spend: r.spend }]));
}

export function nameMap(names: Map<string, string>, id: string | null): UserRef | null {
  return id ? { id, name: names.get(id) ?? "Pengguna" } : null;
}

export async function ownerNames(p: ProdukContext): Promise<Map<string, string>> {
  const ids = new Set<string>();
  for (const m of p.metas) if (m.ownerId) ids.add(m.ownerId);
  for (const e of p.experiments) if (e.ownerId) ids.add(e.ownerId);
  return p.store.userNames([...ids]);
}

export function buildProductRow(
  p: ProdukContext,
  meta: ProductMeta,
  facts: ProductFacts | undefined,
  names: Map<string, string>,
  costs: ReadonlyMap<number, ProductCostFacts> | null,
  economy: ProductEconomy | null,
): ProductRow {
  const raw = p.ds.productById.get(meta.index);
  const canCost = ctxCan(p.ctx, "finance.read");
  const canSpend = ctxCan(p.ctx, "ads.read");
  const f = facts ?? { units: 0, revenue: 0, spend: 0 };
  const stage = stageOf(meta.salesStatus, meta.readiness);
  const open = p.experiments.filter((e) => e.productIndex === meta.index && isOpen(e.status)).length;
  const running = p.experiments.filter((e) => e.productIndex === meta.index && e.status === "running").length;
  const stale = p.metaHeld;
  const why = metaReason(p);
  const cost = canCost ? (costs?.get(meta.index) ?? null) : null;
  // Kontribusi = omzet - refund produk (tanggal konfirmasi) - HPP bersih - biaya variabel nyata - belanja iklan (A4).
  const net = economy ? netProductEconomy(economy.products.get(meta.index), economy) : null;
  // Kontribusi hanya angka bila HPP seluruh barang terjual dan biaya variabel diketahui; kosong = tidak tersedia, bukan nol.
  const contribution: Metric<Money> =
    !canCost || !canSpend
      ? HIDDEN
      : !cost || cost.missing_items > 0
        ? COST_MISSING
        : !net || !net.feeKnown
          ? FEE_MISSING
          : { value: money(f.revenue - net.refundAmount - (cost.cogs - net.costReversed) - net.fee - f.spend), state: stale ? "stale" : "complete", ...(stale ? { reason: why } : {}) };
  return {
    id: productApiId(meta.index),
    sku: meta.sku,
    name: raw?.name ?? meta.sku,
    short: raw?.short ?? "",
    kind: raw?.kind ?? "",
    color: raw?.color ?? "#64748b",
    ...(raw?.image ? { image: raw.image } : {}),
    price: money(raw?.price ?? 0),
    readiness: meta.readiness,
    sales_status: meta.salesStatus === "testing" ? "inactive" : meta.salesStatus,
    stage,
    testing: running > 0,
    open_experiments: open,
    is_bundle: meta.bundle.length > 0,
    unit_cost: canCost ? unitCostMetric(cost?.versions, p.today) : HIDDEN,
    units: f.units,
    paid_revenue: money(f.revenue),
    spend: canSpend ? { value: money(f.spend), state: stale ? "stale" : "complete", ...(stale ? { reason: why } : {}) } : HIDDEN,
    contribution,
    owner: nameMap(names, meta.ownerId),
    revision: meta.revision,
    missing_in_scalev: meta.missingInScalev === true,
  };
}
