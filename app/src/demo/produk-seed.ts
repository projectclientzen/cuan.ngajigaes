// Data sintetis produk dan eksperimen (P3). Dipakai store memori (mode demo) dan seed PostgreSQL (mode test)
// supaya kedua mode menampilkan hal yang sama. Semua nilai simulasi.
import type { ExperimentInput } from "@/domain/produk";

export interface SeedExperiment {
  status: "draft" | "running" | "paused" | "concluded";
  input: ExperimentInput;
  /** Kunci pengguna seed ("owner" | "marketing" ...). */
  owner: string | null;
  verdict?: { verdict: "pass" | "iterate" | "stop" | "insufficient"; reason: string; at: string; reviewOn: string | null };
}

export interface SeedProduct {
  /** Kunci pengguna seed sebagai PIC. */
  owner: string | null;
  /** Komponen bundel: indeks produk dan jumlah. */
  bundle: { componentIndex: number; quantity: number }[];
}

const checklistDone = { landing: true, payment: true, delivery: true, materials: true } as const;
export const SEED_CHECKLIST: Record<string, boolean> = { ...checklistDone };

/** Toko demo: enam produk (indeks sama dengan demo.json). */
export const SEED_PRODUCTS: readonly SeedProduct[] = [
  { owner: "owner", bundle: [] },
  { owner: "marketing", bundle: [] },
  // Kelas yang dijual sebagai bundel: komposisi simulasi
  { owner: "owner", bundle: [{ componentIndex: 3, quantity: 1 }, { componentIndex: 5, quantity: 1 }] },
  { owner: "marketing", bundle: [] },
  { owner: "marketing", bundle: [] },
  { owner: "marketing", bundle: [] },
];

const base = { minEvidence: { min_orders: 10, min_days: 7 }, reviewOn: null, targetCpa: null, capacity: null } as const;

export const SEED_EXPERIMENTS: readonly SeedExperiment[] = [
  {
    status: "running",
    owner: "marketing",
    input: {
      ...base,
      productIndex: 3,
      title: "Hook istri melawan hook suami",
      hypothesis: "Hook yang membuka dengan masalah istri menghasilkan order lunas lebih murah daripada hook yang membuka dengan solusi.",
      variable: "Kalimat pembuka tiga detik pertama",
      kind: "creative",
      startsOn: "2026-12-01",
      endsOn: "2026-12-21",
      spendCap: 5_000_000,
      lossLimit: 1_500_000,
      targetCpa: 60_000,
      capacity: 150,
      minEvidence: { min_orders: 20, min_days: 7 },
      ownerId: null,
      reviewOn: "2026-12-17",
      materials: [
        { arm: "control", label: "Cerita Seorang Istri", adRef: "AD-004", note: null },
        { arm: "variant", label: "Tanya Jawab Keluarga", adRef: "AD-006", note: "Kreatif baru, belum ada order lunas" },
      ],
    },
  },
  {
    status: "running",
    owner: "marketing",
    input: {
      ...base,
      productIndex: 4,
      title: "Bekal umroh: edukasi melawan testimoni",
      hypothesis: "Materi edukasi persiapan umroh menarik pembeli lebih relevan daripada testimoni jamaah.",
      variable: "Format materi (edukasi atau testimoni)",
      kind: "creative",
      startsOn: "2026-12-08",
      endsOn: "2026-12-22",
      spendCap: 3_000_000,
      lossLimit: 1_000_000,
      targetCpa: null,
      capacity: null,
      minEvidence: { min_orders: 60, min_days: 7 },
      ownerId: null,
      reviewOn: "2026-12-18",
      materials: [{ arm: "control", label: "Bekal ke Tanah Suci", adRef: "AD-005", note: null }],
    },
  },
  {
    // Produk aktif yang tetap menguji materi baru (U14, F08)
    status: "running",
    owner: "marketing",
    input: {
      ...base,
      productIndex: 1,
      title: "Hook baru untuk Cara Bersuci",
      hypothesis: "Hook pertanyaan yang sering salah menarik klik lebih murah daripada hook pelajaran langsung.",
      variable: "Gaya hook",
      kind: "creative",
      startsOn: "2026-12-10",
      endsOn: "2026-12-24",
      spendCap: 2_000_000,
      lossLimit: 700_000,
      ownerId: null,
      materials: [{ arm: "variant", label: "Cara Bersuci", adRef: "AD-002", note: null }],
    },
  },
  {
    status: "concluded",
    owner: "owner",
    input: {
      ...base,
      productIndex: 0,
      title: "Tes angka halaman per hari",
      hypothesis: "Menyebut satu halaman per hari lebih meyakinkan pemula daripada menyebut target tamat satu tahun.",
      variable: "Janji pada judul materi",
      kind: "creative",
      startsOn: "2026-11-18",
      endsOn: "2026-11-30",
      spendCap: 4_000_000,
      lossLimit: 1_200_000,
      targetCpa: 55_000,
      ownerId: null,
      reviewOn: "2026-12-14",
      materials: [{ arm: "control", label: "Konsisten 1 Halaman", adRef: "AD-001", note: null }],
    },
    verdict: { verdict: "pass", reason: "CPA di bawah target selama tujuh hari berturut-turut dan bukti order terpenuhi.", at: "2026-11-30T20:00:00+07:00", reviewOn: "2026-12-14" },
  },
  {
    status: "draft",
    owner: "owner",
    input: {
      ...base,
      productIndex: 5,
      title: "Jurnal Syukur: harga Rp59 ribu melawan Rp69 ribu",
      hypothesis: "Harga Rp69 ribu tidak menurunkan konversi lebih dari 10 persen dibanding Rp59 ribu.",
      variable: "Harga jual",
      kind: "price",
      startsOn: null,
      endsOn: null,
      spendCap: 1_500_000,
      lossLimit: 500_000,
      ownerId: null,
      materials: [
        { arm: "control", label: "Harga Rp59.000", adRef: null, note: "Belum dikaitkan ke iklan" },
        { arm: "variant", label: "Harga Rp69.000", adRef: null, note: "Belum dikaitkan ke iklan" },
      ],
    },
  },
];

/** Toko B: satu draf untuk menguji isolasi (kode EXP-001 sama dengan toko demo). */
export const SEED_EXPERIMENTS_B: readonly SeedExperiment[] = [
  {
    status: "draft",
    owner: null,
    input: {
      ...base,
      productIndex: 2,
      title: "Paket Doa Harian: tes harga",
      hypothesis: "Harga Rp49 ribu memberi konversi yang lebih tinggi daripada Rp59 ribu untuk pembeli baru.",
      variable: "Harga jual",
      kind: "price",
      startsOn: null,
      endsOn: null,
      spendCap: 1_000_000,
      lossLimit: 300_000,
      ownerId: null,
      materials: [{ arm: "control", label: "Harga Rp49.000", adRef: null, note: null }],
    },
  },
];

/** SKU Scalev yang belum terpetakan pada mode demo (simulasi; mode test mengambilnya dari order_items). */
export const SEED_UNMAPPED_DEMO = [
  { variant: "SCV-VAR-7781", lines: 7, orders: 7, quantity: 7, value: 553_000, first: "2026-12-03", last: "2026-12-14" },
  { variant: null, lines: 2, orders: 2, quantity: 2, value: 138_000, first: "2026-12-09", last: "2026-12-12" },
] as const;
