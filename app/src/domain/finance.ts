// Laporan keuangan manajemen (PRD 13). Fungsi murni: aman diuji tanpa DB dan aman diimpor klien.
// Uang = integer rupiah. Tanggal bisnis WIB (YYYY-MM-DD).
//
// Urutan laporan (PRD 13, IMPLEMENTASI P3):
//   omzet paid → refund (menurut tanggal konfirmasi) → penjualan bersih → HPP → laba kotor
//   → biaya variabel → belanja iklan aktual → beban operasional → laba operasional.
// "Gross profit" (keputusan MZ 23 Des 2026) adalah angka terpisah, lihat grossProfit(); baris `gross_profit` di laporan
// ini tetap "Laba kotor" versi PRD 13 (penjualan bersih − HPP).
// Setiap sumber lebih dulu dihitung PER ORDER lalu diringkas per hari (lihat DayAgg); tidak ada join
// satu-ke-banyak yang menggandakan nilai di sini.
import type { DataState, IsoDate } from "@/types/api";

export const VARIABLE_CATEGORIES = ["transaction_fee", "commission", "payment_gateway", "other_variable"] as const;
export const OPERATING_CATEGORIES = ["subscription", "vps", "salary", "tools", "other_operating"] as const;
export type VariableCategory = (typeof VARIABLE_CATEGORIES)[number];
export type OperatingCategory = (typeof OPERATING_CATEGORIES)[number];
export type ExpenseCategory = VariableCategory | OperatingCategory;
export type CostClass = "variable" | "operating";

export const CATEGORY_LABEL: Record<ExpenseCategory, string> = {
  transaction_fee: "Biaya transaksi",
  commission: "Komisi",
  payment_gateway: "Biaya payment gateway",
  other_variable: "Biaya variabel lain",
  subscription: "Langganan",
  vps: "VPS dan server",
  salary: "Gaji dan honor",
  tools: "Alat kerja",
  other_operating: "Beban operasional lain",
};

export const classOfCategory = (c: ExpenseCategory): CostClass => ((VARIABLE_CATEGORIES as readonly string[]).includes(c) ? "variable" : "operating");
export const isExpenseCategory = (v: unknown): v is ExpenseCategory =>
  typeof v === "string" && ([...VARIABLE_CATEGORIES, ...OPERATING_CATEGORIES] as readonly string[]).includes(v);

// ---------- agregat harian (masukan laporan) ----------

/** Satu hari bisnis WIB. Semua angka sudah dihitung per order lalu dijumlahkan per hari. */
export interface DayAgg {
  date: IsoDate;
  /** Order lunas menurut tanggal pembayaran penuh pertama. */
  paidOrders: number;
  paidRevenue: number;
  /** Order dibuat pada hari ini (termasuk belum lunas). */
  createdOrders: number;
  createdValue: number;
  /** Order dibuat hari ini yang belum lunas. */
  pendingOrders: number;
  /** HPP item dari order yang lunas hari ini (hanya item yang HPP-nya diketahui). */
  hppGross: number;
  /** Jumlah item lunas hari ini yang HPP-nya belum diisi. */
  itemsMissingCost: number;
  /** Refund terkonfirmasi pada tanggal konfirmasi hari ini. */
  refundCount: number;
  refundAmount: number;
  /** HPP yang benar-benar pulih karena refund hari ini. */
  costReversed: number;
  /** Biaya variabel per kategori yang dibukukan hari ini, dan jumlah barisnya (baris bernilai nol tetap dihitung). */
  variable: Partial<Record<VariableCategory, number>>;
  variableRows: number;
  operating: Partial<Record<OperatingCategory, number>>;
  operatingRows: number;
  /** Belanja iklan aktual hari ini. null = tidak ada data sumber (bukan nol). */
  adSpend: number | null;
  /** Order lunas hari ini yang fee Scalev-nya belum diterima (bukan nol). */
  feePendingOrders: number;
}

/**
 * Definisi tunggal gross profit: omzet lunas apa adanya (refund, HPP dan biaya lain tidak ikut) dikurangi belanja iklan
 * Meta, termasuk iklan tanpa order. null = belanja belum diketahui.
 */
export const grossProfit = (paidRevenue: number, adSpend: number | null): number | null => (adSpend === null ? null : paidRevenue - adSpend);

/** Omzet lunas / belanja Meta. null bila belanja nol atau belum diketahui. */
export const roas = (paidRevenue: number, adSpend: number | null): number | null => (adSpend === null || adSpend <= 0 ? null : paidRevenue / adSpend);

export interface GrossView {
  spend: number | null;
  profit: number | null;
  roas: number | null;
  state: DataState;
  /** Fee payment gateway + Scalev. null = belum ada data. */
  fee: number | null;
  profit_after_fee: number | null;
  fee_state: DataState;
  fee_pending_orders: number;
}

export const emptyDay = (date: IsoDate): DayAgg => ({
  date,
  paidOrders: 0,
  paidRevenue: 0,
  createdOrders: 0,
  createdValue: 0,
  pendingOrders: 0,
  hppGross: 0,
  itemsMissingCost: 0,
  refundCount: 0,
  refundAmount: 0,
  costReversed: 0,
  variable: {},
  variableRows: 0,
  operating: {},
  operatingRows: 0,
  adSpend: null,
  feePendingOrders: 0,
});

export interface MissingCost {
  /** SKU produk. */
  sku: string;
  name: string;
  /** Jumlah item lunas pada periode yang belum punya HPP. */
  items: number;
}

export type LineKey =
  | "paid_revenue"
  | "refunds"
  | "net_sales"
  | "hpp"
  | "gross_profit"
  | "variable_costs"
  | "ad_spend"
  | "contribution_after_ads"
  | "operating_costs"
  | "operating_profit";

export interface StatementLine {
  key: LineKey;
  label: string;
  /** Besaran tanpa tanda (≥ 0). null = belum ada data (bukan nol). */
  amount: number | null;
  /** minus = pengurang, subtotal = hasil akumulasi, plus = pemasukan. */
  kind: "plus" | "minus" | "subtotal";
  state: DataState;
  reason?: string;
}

export type CauseCode = "HPP_MISSING" | "VARIABLE_NOT_RECORDED" | "OPERATING_NOT_RECORDED" | "AD_SPEND_STALE" | "AD_SPEND_UNAVAILABLE" | "AD_SPEND_PARTIAL" | "FEE_PENDING";

/** Penyebab laba sementara. Dua kondisi dibedakan: komponen belum dicatat/kosong vs sumber tertunda. */
export interface Cause {
  code: CauseCode;
  line: LineKey;
  label: string;
  /** Jumlah item/hari yang terdampak bila relevan. */
  count?: number;
}

export interface Statement {
  lines: StatementLine[];
  gross: GrossView;
  /** Subtotal yang diminta PRD 13 tetapi tidak dipajang sebagai baris desain. */
  contribution_before_ads: number | null;
  provisional: boolean;
  causes: Cause[];
  counts: { paid_orders: number; pending_orders: number; created_orders: number; refunds: number };
  created_value: number;
  missing_costs: MissingCost[];
  /** Rincian biaya per kategori pada periode (untuk membuka bukti per baris). */
  variable_breakdown: { category: VariableCategory; amount: number }[];
  operating_breakdown: { category: OperatingCategory; amount: number }[];
}

export type AdSpendState = "complete" | "stale" | "unavailable";

export interface StatementOptions {
  /** Keadaan sumber belanja iklan (Meta): tertunda → stale; belum pernah tersinkron → unavailable. */
  adSpendState: AdSpendState;
  missingCosts?: readonly MissingCost[];
}

const sum = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0);

function mergeCategory<K extends string>(days: readonly DayAgg[], pick: (d: DayAgg) => Partial<Record<K, number>>, order: readonly K[]): { category: K; amount: number }[] {
  const out = new Map<K, number>();
  for (const d of days) for (const [k, v] of Object.entries(pick(d)) as [K, number][]) out.set(k, (out.get(k) ?? 0) + v);
  return order.filter((k) => out.has(k)).map((k) => ({ category: k, amount: out.get(k)! }));
}

/** Bangun laporan laba rugi untuk kumpulan hari. Tidak membagi dengan nol dan tidak mengubah nol sah menjadi kosong. */
export function buildStatement(days: readonly DayAgg[], opts: StatementOptions): Statement {
  const paidOrders = sum(days.map((d) => d.paidOrders));
  const paidRevenue = sum(days.map((d) => d.paidRevenue));
  const refundAmount = sum(days.map((d) => d.refundAmount));
  const refundCount = sum(days.map((d) => d.refundCount));
  const hpp = sum(days.map((d) => d.hppGross)) - sum(days.map((d) => d.costReversed));
  const itemsMissing = sum(days.map((d) => d.itemsMissingCost));
  const variableRows = sum(days.map((d) => d.variableRows));
  const operatingRows = sum(days.map((d) => d.operatingRows));
  const variableBreakdown = mergeCategory(days, (d) => d.variable, VARIABLE_CATEGORIES);
  const operatingBreakdown = mergeCategory(days, (d) => d.operating, OPERATING_CATEGORIES);
  const variable = sum(variableBreakdown.map((b) => b.amount));
  const operating = sum(operatingBreakdown.map((b) => b.amount));

  const daysWithSpend = days.filter((d) => d.adSpend !== null);
  const spendKnown = opts.adSpendState !== "unavailable" && daysWithSpend.length > 0;
  // Belanja nol yang sah (sumber sehat, tidak ada baris) berbeda dari kosong: hanya kosong bila sumber belum tersedia.
  const adSpend: number | null = opts.adSpendState === "unavailable" ? null : sum(daysWithSpend.map((d) => d.adSpend ?? 0));

  const netSales = paidRevenue - refundAmount;
  const labaKotor = netSales - hpp;
  const contributionBefore = labaKotor - variable;
  const contributionAfter = contributionBefore - (adSpend ?? 0);
  const operatingProfit = contributionAfter - operating;

  const causes: Cause[] = [];
  const missingCosts = [...(opts.missingCosts ?? [])];
  if (itemsMissing > 0) {
    const skus = missingCosts.length;
    causes.push({
      code: "HPP_MISSING",
      line: "hpp",
      label: `HPP belum diisi untuk ${itemsMissing} item${skus > 0 ? ` (${skus} SKU)` : ""}`,
      count: itemsMissing,
    });
  }
  if (paidOrders > 0 && variableRows === 0) {
    causes.push({ code: "VARIABLE_NOT_RECORDED", line: "variable_costs", label: "Biaya transaksi dan biaya variabel belum dicatat" });
  }
  const feePending = sum(days.map((d) => d.feePendingOrders));
  if (feePending > 0) {
    causes.push({ code: "FEE_PENDING", line: "variable_costs", label: `Fee Scalev belum diterima untuk ${feePending} order`, count: feePending });
  }
  if (days.length > 0 && operatingRows === 0) {
    causes.push({ code: "OPERATING_NOT_RECORDED", line: "operating_costs", label: "Beban operasional belum dicatat" });
  }
  if (opts.adSpendState === "stale") {
    causes.push({ code: "AD_SPEND_STALE", line: "ad_spend", label: "Sinkron belanja iklan tertunda; nilai terakhir tetap tampil" });
  } else if (opts.adSpendState === "unavailable" || !spendKnown) {
    if (days.length > 0) causes.push({ code: "AD_SPEND_UNAVAILABLE", line: "ad_spend", label: "Belanja iklan belum tersedia dari sumbernya" });
  } else if (daysWithSpend.length < days.length) {
    causes.push({ code: "AD_SPEND_PARTIAL", line: "ad_spend", label: "Belanja iklan hanya tersedia untuk sebagian hari", count: days.length - daysWithSpend.length });
  }

  const lineState = (line: LineKey, base: DataState = "complete"): DataState => {
    const own = causes.filter((c) => c.line === line);
    if (own.some((c) => c.code === "AD_SPEND_STALE")) return "stale";
    if (own.some((c) => c.code === "AD_SPEND_UNAVAILABLE")) return "unavailable";
    if (own.some((c) => c.code === "AD_SPEND_PARTIAL")) return "partial";
    if (own.length > 0) return "incomplete";
    return base;
  };
  const worst = (...states: DataState[]): DataState => {
    for (const s of ["unavailable", "partial", "incomplete", "stale"] as const) if (states.includes(s)) return s;
    return "complete";
  };
  const hppState = lineState("hpp");
  const varState = lineState("variable_costs");
  const spendState = lineState("ad_spend");
  const opState = lineState("operating_costs");

  const variableLabel = variableBreakdown.every((b) => b.category === "transaction_fee") ? "Biaya transaksi" : "Biaya variabel";
  const lines: StatementLine[] = [
    { key: "paid_revenue", label: "Omzet lunas", amount: paidRevenue, kind: "plus", state: "complete" },
    { key: "refunds", label: "Refund", amount: refundAmount, kind: "minus", state: "complete" },
    { key: "net_sales", label: "Penjualan bersih", amount: netSales, kind: "subtotal", state: "complete" },
    { key: "hpp", label: "HPP produk", amount: hpp, kind: "minus", state: hppState, ...(hppState !== "complete" ? { reason: "HPP_MISSING" } : {}) },
    { key: "gross_profit", label: "Laba kotor", amount: labaKotor, kind: "subtotal", state: hppState },
    {
      key: "variable_costs",
      label: variableLabel,
      amount: paidOrders > 0 && variableRows === 0 ? null : variable,
      kind: "minus",
      state: varState,
      ...(varState !== "complete" ? { reason: "NOT_RECORDED" } : {}),
    },
    {
      key: "ad_spend",
      label: "Belanja Meta",
      amount: adSpend,
      kind: "minus",
      state: spendState,
      ...(spendState !== "complete" ? { reason: spendState === "stale" ? "META_STALE" : spendState === "unavailable" ? "META_UNAVAILABLE" : "META_PARTIAL" } : {}),
    },
    { key: "contribution_after_ads", label: "Kontribusi setelah iklan", amount: contributionAfter, kind: "subtotal", state: worst(hppState, varState, spendState) },
    {
      key: "operating_costs",
      label: "Beban operasional",
      amount: days.length > 0 && operatingRows === 0 ? null : operating,
      kind: "minus",
      state: opState,
      ...(opState !== "complete" ? { reason: "NOT_RECORDED" } : {}),
    },
    { key: "operating_profit", label: "Laba operasional", amount: operatingProfit, kind: "subtotal", state: worst(hppState, varState, spendState, opState) },
  ];

  const knownSpend = spendKnown ? adSpend : null;
  const feeRecorded = variableBreakdown.some((b) => b.category === "transaction_fee" || b.category === "payment_gateway");
  const fee = paidOrders > 0 && !feeRecorded ? null : sum(variableBreakdown.filter((b) => b.category === "transaction_fee" || b.category === "payment_gateway").map((b) => b.amount));
  const profit = grossProfit(paidRevenue, knownSpend);
  const gross: GrossView = {
    spend: knownSpend,
    profit,
    roas: roas(paidRevenue, knownSpend),
    state: profit === null && spendState === "complete" ? "unavailable" : spendState,
    fee,
    profit_after_fee: profit === null || fee === null ? null : profit - fee,
    fee_state: fee === null || feePending > 0 ? "incomplete" : "complete",
    fee_pending_orders: feePending,
  };

  return {
    lines,
    gross,
    contribution_before_ads: contributionBefore,
    provisional: causes.length > 0,
    causes,
    counts: {
      paid_orders: paidOrders,
      pending_orders: sum(days.map((d) => d.pendingOrders)),
      created_orders: sum(days.map((d) => d.createdOrders)),
      refunds: refundCount,
    },
    created_value: sum(days.map((d) => d.createdValue)),
    missing_costs: missingCosts,
    variable_breakdown: variableBreakdown,
    operating_breakdown: operatingBreakdown,
  };
}

export const lineAmount = (s: Statement, key: LineKey): number | null => s.lines.find((l) => l.key === key)?.amount ?? null;

// ---------- pagu dan anggaran iklan ----------

export interface Budget {
  /** Pagu iklan bulanan dari rencana; null bila belum diatur. */
  limit: number | null;
  /** Belanja aktual bulan berjalan sampai hari selesai; null bila sumber belum tersedia. */
  spent: number | null;
  /** max(0, pagu − terpakai); null bila salah satu belum diketahui. */
  remaining: number | null;
  /** Persentase terpakai (boleh > 100). null bila pagu kosong atau nol (tidak membagi nol). */
  used_pct: number | null;
  /** Pagu habis atau terlampaui. */
  exhausted: boolean;
}

export function computeBudget(limit: number | null, spent: number | null): Budget {
  const hasLimit = limit !== null && limit > 0;
  const remaining = limit !== null && spent !== null ? Math.max(0, limit - spent) : null;
  return {
    limit,
    spent,
    remaining,
    used_pct: hasLimit && spent !== null ? (spent / limit!) * 100 : null,
    exhausted: limit !== null && spent !== null && spent >= limit,
  };
}

// ---------- alokasi proporsional ----------

/**
 * Bagi `total` ke baris menurut bobot (mis. line_net). Hasil bulat, jumlahnya tepat `total`; sisa pembulatan
 * ditempelkan pada baris terbesar (seri: urutan masukan paling awal), sesuai ERD 9.
 * Bobot nol seluruhnya: seluruh nilai jatuh ke baris pertama agar tidak hilang.
 */
export function allocateProportional<K>(total: number, weights: readonly { key: K; weight: number }[]): Map<K, number> {
  const out = new Map<K, number>();
  if (weights.length === 0) return out;
  if (!Number.isSafeInteger(total) || total < 0) throw new RangeError("total harus bilangan bulat tidak negatif");
  const sumW = weights.reduce((a, w) => a + BigInt(w.weight), 0n);
  if (sumW <= 0n) {
    weights.forEach((w, i) => out.set(w.key, i === 0 ? total : 0));
    return out;
  }
  let assigned = 0;
  let largest = 0;
  weights.forEach((w, i) => {
    const part = Number((BigInt(total) * BigInt(w.weight)) / sumW);
    out.set(w.key, part);
    assigned += part;
    if (w.weight > weights[largest]!.weight) largest = i;
  });
  const rest = total - assigned;
  if (rest !== 0) out.set(weights[largest]!.key, out.get(weights[largest]!.key)! + rest);
  return out;
}

// ---------- HPP berversi ----------

/** Satu versi HPP. `effective_at` berformat ISO dengan offset WIB (mis. 2026-11-01T00:00:00+07:00). */
export interface CostVersionLike {
  effective_at: string;
  unit_cost: number;
  zero_confirmed: boolean;
}

/**
 * HPP yang berlaku pada tanggal bisnis WIB: versi terbaru yang berlaku pada atau sebelum tanggal itu.
 * null = belum ada versi (dibedakan dari nol yang dikonfirmasi). Dipakai demo, yang hanya mengenal tanggal
 * bayar. PostgreSQL membandingkan jam bayar penuh (efektif <= paid_at); pada tanggal berlaku keduanya
 * sama karena versi selalu mulai 00.00 WIB.
 */
export function costOnDate<T extends Pick<CostVersionLike, "effective_at">>(versions: readonly T[], date: IsoDate): T | null {
  let best: T | null = null;
  for (const v of versions) {
    if (v.effective_at.slice(0, 10) > date) continue;
    if (best === null || v.effective_at > best.effective_at) best = v;
  }
  return best;
}
