// Sumber keuangan mode demo: turunan dari dataset sintetis P1 (HPP per unit, fee persen, beban harian) ditambah
// biaya manual yang tersimpan di memori proses. Pencairan bank tidak disimulasikan (null) agar tidak mengarang dana.
import { classOfCategory, costOnDate, emptyDay, type DayAgg, type MissingCost, type OperatingCategory, type VariableCategory } from "@/domain/finance";
import { clampToData, dateToDay, dayToDate, wibDate, DATA_DAYS } from "@/domain/metrics";
import type { ProductEconomy } from "@/domain/produk-ekonomi";
import { getClock, loadDataset, type Dataset } from "../dataset";
import { demoState } from "../demo-state";
import { publishFixtureChange } from "../live";
import type { CostRow, CostVersion, ExpenseRow, FinanceSource, ProductCostFacts } from "./source";

interface ManualExpense extends ExpenseRow {
  seq: number;
}
interface DemoFinance {
  seq: number;
  expenses: ManualExpense[];
  /** HPP berversi per indeks produk (menurun menurut berlaku). Terisi malas dari parameter simulasi. */
  costs: Map<number, CostVersion[]> | null;
}

const g = globalThis as { __ngDemoFinance?: Map<string, DemoFinance> };
const stateOf = (storeId: string): DemoFinance => {
  const m = (g.__ngDemoFinance ??= new Map());
  let s = m.get(storeId);
  if (!s) m.set(storeId, (s = { seq: 0, expenses: [], costs: null }));
  return s;
};

/** Untuk tes. */
export function resetDemoFinance(): void {
  g.__ngDemoFinance = undefined;
}

const SIM_NOTE = "Turunan data simulasi";

/**
 * HPP berversi demo. Awalnya satu versi per produk (nilai parameter simulasi, berlaku 1 Nov 2026) sehingga angka kontrol
 * tidak berubah. Struktur dan aturan pemilihan versi sama dengan sumber PostgreSQL (cost_versions).
 */
function demoCosts(storeId: string, ds: Dataset): Map<number, CostVersion[]> {
  const st = stateOf(storeId);
  if (!st.costs) {
    st.costs = new Map(
      ds.products.map((p) => [
        p.id,
        [{ id: `sim-cost-${p.id}`, effective_at: "2026-11-01T00:00:00+07:00", unit_cost: ds.finance.unitCost, zero_confirmed: false, reason: "Nilai simulasi seragam" }],
      ]),
    );
  }
  return st.costs;
}

/** Untuk tes: ganti riwayat HPP satu produk demo (versi menurun menurut berlaku). */
export async function setDemoCostVersions(storeId: string, productIndex: number, versions: CostVersion[]): Promise<void> {
  const ds = await loadDataset(storeId);
  demoCosts(storeId, ds).set(productIndex, [...versions].sort((a, b) => (a.effective_at < b.effective_at ? 1 : -1)));
}

export function createDemoFinanceSource(): FinanceSource {
  return {
    async daily(ctx, from, to) {
      const ds = await loadDataset(ctx.storeId);
      const fin = ds.finance;
      const costs = demoCosts(ctx.storeId, ds);
      const manual = stateOf(ctx.storeId).expenses.filter((e) => !e.voided);
      const out: DayAgg[] = [];
      for (let d = dateToDay(from); d <= dateToDay(to); d++) {
        const date = dayToDate(d);
        const day = emptyDay(date);
        const inWindow = clampToData({ from: d, to: d }) !== null;
        if (inWindow) {
          for (const o of ds.orders) {
            if (o.day !== d) continue;
            day.createdOrders++;
            day.createdValue += o.amount;
            if (o.status === "Menunggu") day.pendingOrders++;
            else {
              day.paidOrders++;
              day.paidRevenue += o.amount;
              // HPP menurut versi yang berlaku pada tanggal bayar; produk tanpa versi dihitung "HPP kosong", bukan nol.
              const v = costOnDate(costs.get(o.product) ?? [], o.date);
              if (v) day.hppGross += v.unit_cost;
              else day.itemsMissingCost++;
              // Biaya transaksi per order (angka pesanan kelipatan 40 sehingga selalu bulat; round tetap menjaga bilangan bulat).
              day.variable.transaction_fee = (day.variable.transaction_fee ?? 0) + Math.round(o.amount * fin.feeRate);
            }
          }
          if (day.paidOrders > 0) day.variableRows = 1;
          day.operating.other_operating = fin.overheadDaily;
          day.operatingRows = 1;
        }
        for (const e of manual) {
          if (e.booked_on !== date) continue;
          if (e.cost_class === "variable") {
            const k = e.category as VariableCategory;
            day.variable[k] = (day.variable[k] ?? 0) + e.amount;
            day.variableRows++;
          } else {
            const k = e.category as OperatingCategory;
            day.operating[k] = (day.operating[k] ?? 0) + e.amount;
            day.operatingRows++;
          }
        }
        out.push(day);
      }
      return out;
    },

    async missingCosts(ctx, from, to): Promise<MissingCost[]> {
      const ds = await loadDataset(ctx.storeId);
      const costs = demoCosts(ctx.storeId, ds);
      const by = new Map<number, number>();
      for (const o of ds.orders) {
        if (o.status !== "Lunas" || o.day < dateToDay(from) || o.day > dateToDay(to) || clampToData({ from: o.day, to: o.day }) === null) continue;
        if (!costOnDate(costs.get(o.product) ?? [], o.date)) by.set(o.product, (by.get(o.product) ?? 0) + 1);
      }
      return [...by].map(([id, items]) => ({ sku: `SIM-DEMO-${id}`, name: ds.productById.get(id)?.name ?? "Produk", items })).sort((a, b) => b.items - a.items || (a.sku < b.sku ? -1 : 1));
    },

    async productCosts(ctx, from, to) {
      const ds = await loadDataset(ctx.storeId);
      const costs = demoCosts(ctx.storeId, ds);
      const out = new Map<number, ProductCostFacts>(ds.products.map((p) => [p.id, { versions: costs.get(p.id) ?? [], cogs: 0, missing_items: 0 }]));
      for (const o of ds.orders) {
        if (o.status !== "Lunas" || o.day < dateToDay(from) || o.day > dateToDay(to) || clampToData({ from: o.day, to: o.day }) === null) continue;
        const f = out.get(o.product);
        if (!f) continue;
        const v = costOnDate(f.versions, o.date);
        if (v) f.cogs += v.unit_cost;
        else f.missing_items++;
      }
      return out;
    },

    async productEconomy(ctx, from, to) {
      const ds = await loadDataset(ctx.storeId);
      const out: ProductEconomy = { products: new Map(), fee_unlinked: 0, fee_unlinked_rows: 0, store_gross_revenue: 0, store_paid_orders: 0 };
      const at = (id: number) => {
        let f = out.products.get(id);
        if (!f) out.products.set(id, (f = { paid_orders: 0, gross_revenue: 0, refund_amount: 0, refund_count: 0, cost_reversed: 0, fee_direct: 0, fee_rows: 0 }));
        return f;
      };
      for (const p of ds.products) at(p.id);
      for (const o of ds.orders) {
        if (o.status !== "Lunas" || o.day < dateToDay(from) || o.day > dateToDay(to) || clampToData({ from: o.day, to: o.day }) === null) continue;
        const f = at(o.product);
        f.paid_orders++;
        f.gross_revenue += o.amount;
        // Fee simulasi terikat order (sama dengan baris biaya sintetis di expenses()).
        f.fee_direct += Math.round(o.amount * ds.finance.feeRate);
        f.fee_rows++;
        out.store_gross_revenue += o.amount;
        out.store_paid_orders++;
      }
      // Biaya variabel manual (tanpa order) pada rentang. Demo tidak punya refund.
      for (const e of stateOf(ctx.storeId).expenses) {
        if (e.voided || e.cost_class !== "variable" || e.booked_on < from || e.booked_on > to) continue;
        out.fee_unlinked += e.amount;
        out.fee_unlinked_rows++;
      }
      return out;
    },

    async expenses(ctx, q) {
      const ds = await loadDataset(ctx.storeId);
      const synth: ExpenseRow[] = [];
      for (let d = dateToDay(q.from); d <= dateToDay(q.to); d++) {
        if (d < 0 || d >= DATA_DAYS) continue;
        const date = dayToDate(d);
        const paidToday = ds.orders.filter((o) => o.day === d && o.status === "Lunas");
        if (paidToday.length > 0) {
          synth.push({
            id: `sim-fee-${date}`, booked_on: date, cost_class: "variable", category: "transaction_fee",
            amount: paidToday.reduce((a, o) => a + Math.round(o.amount * ds.finance.feeRate), 0),
            source: "simulation", external_ref: `SIM-FEE-${date}`, evidence_ref: null, note: `${SIM_NOTE}: ${paidToday.length} order lunas`,
            order_ref: null, created_by: null, voided: false, void_reason: null,
          });
        }
        synth.push({
          id: `sim-opex-${date}`, booked_on: date, cost_class: "operating", category: "other_operating", amount: ds.finance.overheadDaily,
          source: "simulation", external_ref: `SIM-OPEX-${date}`, evidence_ref: null, note: `${SIM_NOTE}: beban usaha harian`,
          order_ref: null, created_by: null, voided: false, void_reason: null,
        });
      }
      const all = [...synth, ...stateOf(ctx.storeId).expenses.filter((e) => e.booked_on >= q.from && e.booked_on <= q.to)]
        .filter((e) => q.costClass === null || e.cost_class === q.costClass)
        .sort((a, b) => (a.booked_on === b.booked_on ? b.id.localeCompare(a.id) : a.booked_on < b.booked_on ? 1 : -1));
      return { rows: all.slice(q.offset, q.offset + q.limit), total: all.length, sum: all.filter((e) => !e.voided).reduce((a, e) => a + e.amount, 0) };
    },

    async createExpense(ctx, input) {
      const s = stateOf(ctx.storeId);
      const dup = input.external_ref ? s.expenses.find((e) => e.external_ref === input.external_ref) : undefined;
      if (dup) {
        const same = dup.category === input.category && dup.amount === input.amount && dup.booked_on === input.booked_on;
        return same ? { ok: true, row: dup, created: false } : { ok: false, conflict: true };
      }
      const row: ManualExpense = {
        seq: ++s.seq,
        id: `demo-exp-${String(s.seq).padStart(3, "0")}`,
        booked_on: input.booked_on,
        cost_class: classOfCategory(input.category),
        category: input.category,
        amount: input.amount,
        source: "manual",
        external_ref: input.external_ref,
        evidence_ref: input.evidence_ref,
        note: input.note,
        order_ref: null,
        created_by: ctx.user.name,
        voided: false,
        void_reason: null,
      };
      s.expenses.push(row);
      (await demoState(ctx.storeId)).counter++;
      publishFixtureChange("payment");
      return { ok: true, row, created: true };
    },

    async voidExpense(ctx, id, reason) {
      const e = stateOf(ctx.storeId).expenses.find((x) => x.id === id);
      if (!e) return "not_found";
      if (e.voided) return "already_voided";
      e.voided = true;
      e.void_reason = reason;
      (await demoState(ctx.storeId)).counter++;
      publishFixtureChange("payment");
      return "ok";
    },

    async costs(ctx) {
      const ds = await loadDataset(ctx.storeId);
      const costs = demoCosts(ctx.storeId, ds);
      const today = wibDate(getClock().now());
      const rows: CostRow[] = ds.products.map((p) => {
        const versions = costs.get(p.id) ?? [];
        return { product_id: `product-${p.id}`, sku: `SIM-DEMO-${p.id}`, name: p.name, current: costOnDate(versions, today), versions };
      });
      return { rows, editable: false };
    },

    async addCost() {
      return { ok: false, code: "READ_ONLY" };
    },

    async topups(): Promise<{ total: number; rows: never[] }> {
      return { total: 0, rows: [] };
    },

    async funds(): Promise<null> {
      return null;
    },

    async reconcile() {
      return { ok: false, code: "NOT_FOUND" };
    },
  };
}
