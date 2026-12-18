// Sumber data keuangan. Dua implementasi dengan kontrak sama: PostgreSQL (test/live) dan memori (demo).
// Semua metode menerima konteks akses dan hanya membaca/menulis toko sesi (ctx.storeId / ctx.storeUuid).
import type { ProductEconomy } from "@/domain/produk-ekonomi";
import type { CostClass, DayAgg, ExpenseCategory, MissingCost } from "@/domain/finance";
import type { IsoDate } from "@/types/api";
import { getEnv } from "../env";
import type { AuthContext } from "../auth";
import { createDemoFinanceSource } from "./demo";
import { createPgFinanceSource } from "./pg";

export interface ExpenseRow {
  id: string;
  booked_on: IsoDate;
  cost_class: CostClass;
  category: ExpenseCategory;
  amount: number;
  source: "manual" | "provider" | "simulation";
  external_ref: string | null;
  evidence_ref: string | null;
  note: string | null;
  /** ID order eksternal bila biaya terikat order (mis. fee transaksi). */
  order_ref: string | null;
  created_by: string | null;
  voided: boolean;
  void_reason: string | null;
}

export interface ExpenseInput {
  category: ExpenseCategory;
  amount: number;
  booked_on: IsoDate;
  external_ref: string | null;
  evidence_ref: string | null;
  note: string | null;
}

export interface ExpenseQuery {
  from: IsoDate;
  to: IsoDate;
  costClass: CostClass | null;
  offset: number;
  limit: number;
}

export type CreateExpenseResult = { ok: true; row: ExpenseRow; created: boolean } | { ok: false; conflict: true };
export type VoidResult = "ok" | "not_found" | "already_voided";

export interface CostVersion {
  id: string;
  effective_at: string;
  unit_cost: number;
  zero_confirmed: boolean;
  reason: string | null;
}
export interface CostRow {
  product_id: string;
  sku: string;
  name: string;
  /** HPP berlaku sekarang; null = belum diisi (dibedakan dari nol yang dikonfirmasi). */
  current: CostVersion | null;
  versions: CostVersion[];
}
export interface CostInput {
  product_id: string;
  unit_cost: number;
  effective_on: IsoDate;
  zero_confirmed: boolean;
  reason: string;
}
export type AddCostResult = { ok: true; version: CostVersion } | { ok: false; code: "PRODUCT_NOT_FOUND" | "DUPLICATE_VERSION" | "READ_ONLY" };

export interface TopupRow {
  id: string;
  transferred_on: IsoDate;
  amount: number;
  external_ref: string | null;
  note: string | null;
}

export interface PayoutRow {
  id: string;
  external_ref: string;
  status: "requested" | "processing" | "transferred" | "received" | "failed";
  requested_at: string;
  transferred_at: string | null;
  bank_received_at: string | null;
  gross: number;
  deductions: number;
  net: number;
  bank_amount: number | null;
  /** net − bank_amount; null sebelum masuk bank. */
  difference: number | null;
  lines: number;
  reconciliation: { outcome: "matched" | "difference_explained" | "difference_open"; reason: string; checked_at: string } | null;
}

export interface FundsView {
  /** Pembayaran penyedia pada periode (nilai transaksi, bukan omzet). */
  paid: number;
  settled: number;
  unsettled: number;
  /** Saldo tersedia menurut penyedia: snapshot TERBARU per koneksi, tidak dijumlahkan lintas waktu. */
  balances: { provider: string; as_of: string; available: number; pending: number }[];
  requested: number;
  in_transit: number;
  bank_received: number;
  difference: number;
  payouts: PayoutRow[];
}

export interface ReconcileInput {
  outcome: "matched" | "difference_explained" | "difference_open";
  reason: string;
  evidence_ref: string | null;
}
export type ReconcileResult =
  | { ok: true; difference: number }
  | { ok: false; code: "NOT_FOUND" | "NOT_RECEIVED" | "OUTCOME_MISMATCH"; difference?: number };

/** HPP satu produk pada rentang: seluruh versi, nilai barang terjual dan baris item yang HPP-nya kosong. */
export interface ProductCostFacts {
  /** Urut efektif menurun. */
  versions: CostVersion[];
  /** HPP barang terjual (order lunas pada rentang), dihitung per order menurut versi pada tanggal bayar. */
  cogs: number;
  /** Baris item lunas pada rentang yang tidak punya HPP. cogs hanya memuat baris yang HPP-nya diketahui. */
  missing_items: number;
}

export interface FinanceSource {
  /** Agregat harian per order → hari. `adSpend` selalu null di sini; belanja iklan diisi oleh lapisan layanan. */
  daily(ctx: AuthContext, from: IsoDate, to: IsoDate): Promise<DayAgg[]>;
  missingCosts(ctx: AuthContext, from: IsoDate, to: IsoDate): Promise<MissingCost[]>;
  /**
   * HPP per produk (kunci: indeks produk pada dataset = urutan katalog toko). Setiap order dibebankan seluruhnya
   * ke produk item pertamanya, aturan yang sama dengan omzet per produk, sehingga jumlah semua produk = HPP laporan.
   * Semua produk toko ikut, juga yang tanpa penjualan. Pemanggil wajib menahan hasilnya untuk peran tanpa finance.read.
   */
  productCosts(ctx: AuthContext, from: IsoDate, to: IsoDate): Promise<Map<number, ProductCostFacts>>;
  /**
   * Penjualan bersih dan biaya variabel nyata per produk (A4): refund menurut tanggal konfirmasi, biaya variabel dari tabel
   * biaya keuangan (terikat order, atau tanpa order lalu dialokasikan proporsional omzet). Aturan pembebanan produk sama
   * dengan productCosts. Pemanggil wajib menahan hasilnya untuk peran tanpa finance.read.
   */
  productEconomy(ctx: AuthContext, from: IsoDate, to: IsoDate): Promise<ProductEconomy>;
  expenses(ctx: AuthContext, q: ExpenseQuery): Promise<{ rows: ExpenseRow[]; total: number; sum: number }>;
  createExpense(ctx: AuthContext, input: ExpenseInput): Promise<CreateExpenseResult>;
  voidExpense(ctx: AuthContext, id: string, reason: string): Promise<VoidResult>;
  costs(ctx: AuthContext): Promise<{ rows: CostRow[]; editable: boolean }>;
  addCost(ctx: AuthContext, input: CostInput): Promise<AddCostResult>;
  topups(ctx: AuthContext, from: IsoDate, to: IsoDate): Promise<{ total: number; rows: TopupRow[] }>;
  /** null = data pencairan belum tersedia pada mode ini (demo). */
  funds(ctx: AuthContext, from: IsoDate, to: IsoDate): Promise<FundsView | null>;
  reconcile(ctx: AuthContext, payoutId: string, input: ReconcileInput): Promise<ReconcileResult>;
}

let src: FinanceSource | undefined;
export function getFinanceSource(): FinanceSource {
  if (src) return src;
  src = getEnv().mode === "demo" ? createDemoFinanceSource() : createPgFinanceSource();
  return src;
}
