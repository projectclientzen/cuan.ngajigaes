import { z } from "zod";
import { clampToData, dateToDay, dayToDate, money, type DayRange, type ResolvedPeriod, defaultPeriod } from "@/domain/metrics";
import type { Metric, Money } from "@/types/api";
import {
  allowedSalesTargets,
  checklistItems,
  isOpen,
  parseProductId,
  planProductPatch,
  productApiId,
  tabMatches,
  type Derived,
  type ProductMeta,
} from "@/domain/produk";
import { PRODUCT_TABS, type ProductDetailResponse, type ProductListResponse, type ProductPatchRequest, type ProductTab, type UnmappedResponse } from "@/types/produk";
import { ctxCan, errorJson, json, type AuthContext } from "../auth";
import { buildEnvelope } from "../dataset";
import { getFinanceSource } from "../finance/source";
import { parseBody, parsePeriod, queryObject, unprocessable } from "../params";
import { buildProductRow, loadProduk, ownerNames, productCostFacts, productEconomyFacts, productFacts, isRestricted, currentCost, type ProdukContext } from "./context";

const tabSchema = z.enum(PRODUCT_TABS);

function filtersOf(p: ResolvedPeriod) {
  return { from: p.from, to: p.to };
}

function recommendations(p: ProdukContext) {
  return { enabled: !p.metaHeld, reasons: p.metaReasons };
}

/** Omzet lunas pada rentang dari order yang produknya tidak ada di katalog (belum terpetakan). */
function unmappedPaidRevenue(p: ProdukContext, range: DayRange): number {
  const c = clampToData(range);
  if (!c) return 0;
  let sum = 0;
  for (const o of p.ds.orders) if (o.status === "Lunas" && o.day >= c.from && o.day <= c.to && !p.ds.productById.has(o.product)) sum += o.amount;
  return sum;
}

async function unmappedSummary(p: ProdukContext, range: DayRange) {
  if (isRestricted(p.ctx)) return null;
  const rows = await p.store.listUnmapped(p.ref);
  return {
    variants: rows.length,
    lines: rows.reduce((s, r) => s + r.lines, 0),
    value: money(rows.reduce((s, r) => s + r.value, 0)),
    paid_revenue: money(unmappedPaidRevenue(p, range)),
  };
}

export async function getProducts(ctx: AuthContext, url: URL): Promise<Response> {
  const q = queryObject(url.searchParams);
  const period = parsePeriod(q);
  if (!period.ok) return period.response;
  const tab = tabSchema.safeParse(q.tab ?? "all");
  if (!tab.success) return unprocessable("tab tidak dikenal.");
  const p = await loadProduk(ctx);
  const names = await ownerNames(p);
  const facts = productFacts(p, period.value.range);
  const costs = await productCostFacts(p, period.value.range);
  const economy = await productEconomyFacts(p, period.value.range);
  const all = p.metas.filter((m) => p.visible.has(m.index)).map((m) => buildProductRow(p, m, facts.get(m.index), names, costs, economy));
  const counts = Object.fromEntries(PRODUCT_TABS.map((t) => [t, all.filter((r) => tabMatches(t, r.stage, r.testing)).length])) as Record<ProductTab, number>;
  // Urut omzet menurun seperti desain acuan; seri mengikuti urutan katalog.
  const rows = all.filter((r) => tabMatches(tab.data, r.stage, r.testing)).sort((a, b) => Number(b.paid_revenue) - Number(a.paid_revenue));
  const body: ProductListResponse = {
    ...buildEnvelope(ctx, p.ds, p.st, filtersOf(period.value)),
    tab: tab.data,
    rows,
    counts,
    total_count: rows.length,
    unmapped: await unmappedSummary(p, period.value.range),
    recommendations: recommendations(p),
    catalog_synced_at: p.metas.reduce<string | null>((max, m) => (m.syncedAt && (!max || m.syncedAt > max) ? m.syncedAt : max), null),
  };
  return json(body);
}

/** Cek kesiapan "HPP": ada versi HPP yang berlaku hari ini (Rp0 yang dikonfirmasi keuangan juga sah). Tanpa finance.read, dinilai dari keuangan tanpa membuka angkanya. */
async function derivedFor(p: ProdukContext, index: number, price: number): Promise<Derived> {
  const costs = await getFinanceSource().productCosts(p.ctx, p.today, p.today);
  return { mapped: true, price: price > 0, hpp: currentCost(costs.get(index)?.versions ?? [], p.today) !== null };
}

async function detail(p: ProdukContext, meta: ProductMeta, period: ResolvedPeriod): Promise<ProductDetailResponse> {
  const { ctx } = p;
  const names = await ownerNames(p);
  const facts = productFacts(p, period.range);
  const costs = await productCostFacts(p, period.range);
  const economy = await productEconomyFacts(p, period.range);
  const row = buildProductRow(p, meta, facts.get(meta.index), names, costs, economy);
  const price = Number(row.price);
  const derived = await derivedFor(p, meta.index, price);
  const items = checklistItems(meta, derived);
  const complete = items.every((i) => i.done);
  const canWrite = ctxCan(ctx, "products.write") && p.visible.has(meta.index);
  const canCost = ctxCan(ctx, "finance.read");
  // HPP bundel = jumlah HPP komponen yang berlaku hari ini (pembanding). Satu komponen tanpa versi = tidak tersedia.
  const bundleCost = (): Metric<Money> => {
    if (!canCost || !costs) return { value: null, state: "unavailable", reason: "FORBIDDEN_FIELD" };
    let sum = 0;
    for (const l of meta.bundle) {
      const v = currentCost(costs.get(l.componentIndex)?.versions ?? [], p.today);
      if (!v) return { value: null, state: "unavailable", reason: "COST_MISSING" };
      sum += v.unit_cost * l.quantity;
    }
    return { value: money(sum), state: "complete" };
  };
  const ownCost = canCost ? (costs?.get(meta.index) ?? null) : null;
  const bundleLines = meta.bundle
    .filter((l) => p.visible.has(l.componentIndex))
    .map((l) => ({ component_id: productApiId(l.componentIndex), name: p.ds.productById.get(l.componentIndex)?.name ?? "Produk", quantity: l.quantity }));
  const usedIn = p.metas
    .filter((m) => p.visible.has(m.index) && m.bundle.some((l) => l.componentIndex === meta.index))
    .map((m) => ({ id: productApiId(m.index), name: p.ds.productById.get(m.index)?.name ?? m.sku }));
  const open = p.experiments.filter((e) => e.productIndex === meta.index && isOpen(e.status)).length;

  const held: Record<string, string> = {};
  const missing = items.filter((i) => !i.done).map((i) => i.label);
  if (meta.readiness !== "ready" && missing.length) held.ready = `Cek kesiapan belum lengkap: ${missing.join(", ")}.`;
  if (meta.readiness !== "ready") held.active = "Produk belum siap jual. Lengkapi cek kesiapan dulu.";
  if (open > 0) held.retired = "Produk masih punya eksperimen berjalan atau dijeda. Selesaikan atau batalkan dulu.";

  const recent = p.ds.orders
    .filter((o) => o.product === meta.index && o.status === "Lunas")
    .sort((a, b) => b.day - a.day || (a.id < b.id ? 1 : -1))
    .slice(0, 5)
    .map((o) => ({ id: o.id, date: dayToDate(o.day), amount: money(o.amount) }));

  return {
    ...buildEnvelope(ctx, p.ds, p.st, filtersOf(period)),
    product: row,
    checklist: items,
    checklist_complete: complete,
    bundle: {
      lines: bundleLines,
      used_in: usedIn,
      unit_cost: bundleCost(),
    },
    cost: {
      unit_cost: row.unit_cost,
      source: "finance",
      simulated: ctx.simulation,
      versions: ownCost ? ownCost.versions.map((v) => ({ id: v.id, effective_at: v.effective_at, unit_cost: money(v.unit_cost), zero_confirmed: v.zero_confirmed, reason: v.reason })) : null,
      current_id: ownCost ? (currentCost(ownCost.versions, p.today)?.id ?? null) : null,
    },
    experiments: p.experiments
      .filter((e) => e.productIndex === meta.index && ctxCan(ctx, "experiments.read"))
      .map((e) => ({ id: e.code, title: e.title, status: e.status, verdict: e.verdict, starts_on: e.startsOn, ends_on: e.endsOn }))
      .reverse(),
    recent_orders: ctxCan(ctx, "orders.read") ? recent : [],
    assignable_owners: canWrite ? await p.store.owners(p.ref) : null,
    bundle_candidates: canWrite
      ? p.metas.filter((m) => m.index !== meta.index && p.visible.has(m.index)).map((m) => ({ id: productApiId(m.index), name: p.ds.productById.get(m.index)?.name ?? m.sku }))
      : null,
    ad_options: ctxCan(ctx, "ads.read")
      ? p.ds.ads
          .filter((a) => a.product === meta.index)
          .map((a) => {
            const id = `AD-${String(a.id + 1).padStart(3, "0")}`;
            const user = p.experiments.find((e) => isOpen(e.status) && e.materials.some((m) => m.adRef === id));
            return { id, name: a.name, in_use_by: user?.code ?? null };
          })
      : null,
    can_write: canWrite,
    allowed_sales_status: allowedSalesTargets(meta.salesStatus),
    held,
    links: {
      orders: `/data?product=${productApiId(meta.index)}`,
      ads: ctxCan(ctx, "ads.read") ? "/iklan" : null,
    },
  };
}

function findVisible(p: ProdukContext, id: string): ProductMeta | null {
  const idx = parseProductId(id);
  if (idx === null || !p.visible.has(idx)) return null;
  return p.metas.find((m) => m.index === idx) ?? null;
}

const notFound = () => errorJson(404, "NOT_FOUND", "Produk tidak ditemukan.");

export async function getProduct(ctx: AuthContext, id: string, url: URL): Promise<Response> {
  const period = parsePeriod(queryObject(url.searchParams));
  if (!period.ok) return period.response;
  const p = await loadProduk(ctx);
  const meta = findVisible(p, id);
  if (!meta) return notFound();
  return json(await detail(p, meta, period.value));
}

const patchSchema = z
  .object({
    revision: z.number().int().min(1),
    readiness: z.enum(["draft", "ready"]).optional(),
    sales_status: z.enum(["inactive", "active", "paused", "retired"]).optional(),
    checklist: z.record(z.string(), z.boolean()).optional(),
    owner_id: z.string().min(1).max(64).nullable().optional(),
    bundle: z.array(z.object({ component_id: z.string().regex(/^product-\d{1,6}$/), quantity: z.number().int() })).max(50).optional(),
    reason: z.string().trim().max(300).optional(),
  })
  .strict();

export async function patchProduct(ctx: AuthContext, id: string, req: Request): Promise<Response> {
  const body = await parseBody(req, patchSchema);
  if (!body.ok) return body.response;
  const b: ProductPatchRequest = body.value;
  const p = await loadProduk(ctx);
  const meta = findVisible(p, id);
  if (!meta) return notFound();
  const conflict = () => errorJson(409, "CONFLICT", "Produk sudah diubah oleh pengguna lain. Muat ulang untuk melihat revisi terbaru.");
  if (meta.revision !== b.revision) return conflict();

  const plan = planProductPatch(
    meta,
    {
      readiness: b.readiness,
      sales_status: b.sales_status,
      checklist: b.checklist,
      bundle: b.bundle?.map((l) => ({ componentIndex: parseProductId(l.component_id) ?? -1, quantity: l.quantity })),
    },
    {
      derived: await derivedFor(p, meta.index, p.ds.productById.get(meta.index)?.price ?? 0),
      openExperiments: p.experiments.filter((e) => e.productIndex === meta.index && isOpen(e.status)).length,
      all: p.metas,
      knownIndexes: new Set([...p.visible].filter((i) => i !== meta.index)),
    },
  );
  if (!plan.ok) return errorJson(plan.status, plan.code, plan.message);
  const next = { ...plan.next, ownerId: b.owner_id === undefined ? plan.next.ownerId : b.owner_id };

  const saved = await p.store.saveProduct(p.ref, next, b.revision, { id: ctx.user.id, name: ctx.user.name });
  if (!saved.ok) {
    switch (saved.reason) {
      case "conflict":
        return conflict();
      case "not_found":
        return notFound();
      case "owner_invalid":
        return unprocessable("PIC harus pengguna yang punya akses ke toko ini.", "OWNER_INVALID");
      case "cycle":
        return unprocessable("Komposisi ini membentuk siklus antar bundel.", "BUNDLE_CYCLE");
      default:
        return unprocessable("Perubahan produk ditolak.", saved.reason.toUpperCase());
    }
  }
  const fresh = await loadProduk(ctx);
  const m = findVisible(fresh, id)!;
  const period = parsePeriod({});
  if (!period.ok) return period.response;
  return json(await detail(fresh, m, period.value));
}

export async function getUnmapped(ctx: AuthContext): Promise<Response> {
  const p = await loadProduk(ctx);
  // Varian tanpa produk tidak punya cakupan produk: akun terbatas tidak boleh melihat nilainya.
  if (isRestricted(ctx)) return errorJson(403, "FORBIDDEN", "Anda tidak memiliki akses ke data ini.");
  const rows = await p.store.listUnmapped(p.ref);
  const body: UnmappedResponse = {
    ...buildEnvelope(ctx, p.ds, p.st, defaultPeriod()),
    rows: rows.map((r) => ({ variant_id: r.variant, lines: r.lines, orders: r.orders, quantity: r.quantity, value: money(r.value), first_seen: r.first, last_seen: r.last })),
    summary: {
      variants: rows.length,
      lines: rows.reduce((s, r) => s + r.lines, 0),
      value: money(rows.reduce((s, r) => s + r.value, 0)),
      paid_revenue: money(unmappedPaidRevenue(p, { from: dateToDay(defaultPeriod().from), to: dateToDay(defaultPeriod().to) })),
    },
    note: rows.length === 0 ? "Semua baris item memiliki produk. Daftar kosong hanya berarti tidak ada SKU yang menunggu pemetaan." : null,
  };
  return json(body);
}
