// Konteks bersama builder produk dan eksperimen: dataset terpotong cakupan, metadata dari store, pagu dan hari ini.
import { wibDate, toWibIso, money, productBreakdown, type DayRange } from "@/domain/metrics";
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
import { getRepository } from "../repo";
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
  budget: number;
  today: string;
  now: string;
}

/** Indeks produk yang terlihat: seluruh toko, atau hanya yang di-grant (kontak PIC saja tidak memberi akses katalog). */
export function visibleIndexes(ctx: AuthContext, all: readonly number[]): Set<number> {
  const g = ctx.grants;
  if (g.products === null && !g.assignedOnly) return new Set(all);
  return new Set((g.products ?? []).map((p) => parseProductId(p)).filter((n): n is number => n !== null && all.includes(n)));
}

export const isRestricted = (ctx: AuthContext): boolean => ctx.grants.products !== null || ctx.grants.assignedOnly;

export async function loadProduk(ctx: AuthContext): Promise<ProdukContext> {
  const store = getProdukStore();
  const ref: StoreRef = { code: ctx.storeId, uuid: ctx.storeUuid };
  const [{ ds, st }, metas, experiments, budget] = await Promise.all([
    loadContext(ctx),
    store.listProducts(ref),
    store.listExperiments(ref),
    getRepository().getAdBudget(ctx.storeId),
  ]);
  const clock = getClock().now();
  return { ctx, ds, st, store, ref, metas, experiments, visible: visibleIndexes(ctx, metas.map((m) => m.index)), budget, today: wibDate(clock), now: toWibIso(clock) };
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

export function buildProductRow(p: ProdukContext, meta: ProductMeta, facts: ProductFacts | undefined, names: Map<string, string>): ProductRow {
  const raw = p.ds.productById.get(meta.index);
  const canCost = ctxCan(p.ctx, "finance.read");
  const canSpend = ctxCan(p.ctx, "ads.read");
  const f = facts ?? { units: 0, revenue: 0, spend: 0 };
  const stage = stageOf(meta.salesStatus, meta.readiness);
  const open = p.experiments.filter((e) => e.productIndex === meta.index && isOpen(e.status)).length;
  const running = p.experiments.filter((e) => e.productIndex === meta.index && e.status === "running").length;
  const stale = p.st.metaStale;
  const unit = p.ds.finance.unitCost;
  const fees = Math.round(f.revenue * p.ds.finance.feeRate);
  return {
    id: productApiId(meta.index),
    sku: meta.sku,
    name: raw?.name ?? meta.sku,
    short: raw?.short ?? "",
    kind: raw?.kind ?? "",
    color: raw?.color ?? "#64748b",
    price: money(raw?.price ?? 0),
    readiness: meta.readiness,
    sales_status: meta.salesStatus === "testing" ? "inactive" : meta.salesStatus,
    stage,
    testing: running > 0,
    open_experiments: open,
    is_bundle: meta.bundle.length > 0,
    unit_cost: canCost ? { value: money(unit), state: "complete" } : HIDDEN,
    units: f.units,
    paid_revenue: money(f.revenue),
    spend: canSpend ? { value: money(f.spend), state: stale ? "stale" : "complete", ...(stale ? { reason: "META_STALE" } : {}) } : HIDDEN,
    contribution:
      canCost && canSpend
        ? { value: money(f.revenue - f.units * unit - fees - f.spend), state: stale ? "stale" : "complete", ...(stale ? { reason: "META_STALE" } : {}) }
        : HIDDEN,
    owner: nameMap(names, meta.ownerId),
    revision: meta.revision,
  };
}
