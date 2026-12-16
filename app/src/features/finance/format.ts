// Format tampilan keuangan. Uang sampai klien berupa string integer; null berarti belum ada data (bukan nol).
import { rp } from "@/domain/format";
import type { DataState } from "@/types/api";

export const parseRp = (s: string | null | undefined): number | null => (s == null || !/^-?\d+$/.test(s) ? null : Number(s));

/** "Rp1.300.175" atau pengganti bila kosong. Pengurang diberi awalan "- ". */
export function moneyText(s: string | null, opts: { minus?: boolean; empty?: string } = {}): string {
  const n = parseRp(s);
  if (n === null) return opts.empty ?? "Belum ada data";
  return (opts.minus && n !== 0 ? "- " : "") + rp(n);
}

export const stateLabel: Record<DataState, string> = {
  complete: "Lengkap",
  stale: "Tertunda",
  incomplete: "Sementara",
  partial: "Sebagian",
  unavailable: "Belum tersedia",
};

export const PAYOUT_STATUS: Record<string, { label: string; tone: "green" | "amber" | "gray" | "red" | "blue" }> = {
  requested: { label: "Diajukan", tone: "amber" },
  processing: { label: "Diproses", tone: "amber" },
  transferred: { label: "Dikirim", tone: "blue" },
  received: { label: "Masuk bank", tone: "green" },
  failed: { label: "Gagal", tone: "red" },
};

export const RECON_OUTCOME: Record<string, { label: string; tone: "green" | "amber" | "gray" | "red" | "blue" }> = {
  matched: { label: "Cocok", tone: "green" },
  difference_explained: { label: "Selisih dijelaskan", tone: "blue" },
  difference_open: { label: "Selisih terbuka", tone: "red" },
};

export const EXPENSE_CATEGORIES: { value: string; label: string; cls: "variable" | "operating" }[] = [
  { value: "transaction_fee", label: "Biaya transaksi", cls: "variable" },
  { value: "commission", label: "Komisi", cls: "variable" },
  { value: "payment_gateway", label: "Biaya payment gateway", cls: "variable" },
  { value: "other_variable", label: "Biaya variabel lain", cls: "variable" },
  { value: "subscription", label: "Langganan", cls: "operating" },
  { value: "vps", label: "VPS dan server", cls: "operating" },
  { value: "salary", label: "Gaji dan honor", cls: "operating" },
  { value: "tools", label: "Alat kerja", cls: "operating" },
  { value: "other_operating", label: "Beban operasional lain", cls: "operating" },
];
