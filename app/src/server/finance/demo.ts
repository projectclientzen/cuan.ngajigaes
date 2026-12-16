// Sumber keuangan mode demo: turunan dari dataset sintetis P1 (HPP per unit, fee persen, beban harian) ditambah
// biaya manual yang tersimpan di memori proses. Pencairan bank tidak disimulasikan (null) agar tidak mengarang dana.
import { classOfCategory, emptyDay, type DayAgg, type MissingCost, type OperatingCategory, type VariableCategory } from "@/domain/finance";
import { clampToData, dateToDay, dayToDate, DATA_DAYS } from "@/domain/metrics";
import { loadDataset } from "../dataset";
import { demoState } from "../demo-state";
import { publishFixtureChange } from "../live";
import type { CostRow, ExpenseRow, FinanceSource } from "./source";

interface ManualExpense extends ExpenseRow {
  seq: number;
}
interface DemoFinance {
  seq: number;
  expenses: ManualExpense[];
}

const g = globalThis as { __ngDemoFinance?: Map<string, DemoFinance> };
const stateOf = (storeId: string): DemoFinance => {
  const m = (g.__ngDemoFinance ??= new Map());
  let s = m.get(storeId);
  if (!s) m.set(storeId, (s = { seq: 0, expenses: [] }));
  return s;
};

/** Untuk tes. */
export function resetDemoFinance(): void {
  g.__ngDemoFinance = undefined;
}

const SIM_NOTE = "Turunan data simulasi";

export function createDemoFinanceSource(): FinanceSource {
  return {
    async daily(ctx, from, to) {
      const ds = await loadDataset(ctx.storeId);
      const fin = ds.finance;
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
              day.hppGross += fin.unitCost;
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

    async missingCosts(): Promise<MissingCost[]> {
      return []; // HPP simulasi seragam untuk semua produk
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
      const rows: CostRow[] = ds.products.map((p) => {
        const v = { id: `sim-cost-${p.id}`, effective_at: "2026-11-01T00:00:00+07:00", unit_cost: ds.finance.unitCost, zero_confirmed: false, reason: "Nilai simulasi seragam" };
        return { product_id: `product-${p.id}`, sku: `SIM-DEMO-${p.id}`, name: p.name, current: v, versions: [v] };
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
