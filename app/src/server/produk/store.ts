// Penyimpanan produk dan eksperimen. Aturan bisnis ada di src/domain/produk.ts; store hanya menyimpan,
// menegakkan kunci revisi serta batasan yang harus atomik (dana, iklan eksklusif, idempotensi).
import type { ExperimentInput, ExperimentRecord, ProductMeta } from "@/domain/produk";
import { getEnv } from "../env";
import { createMemoryStore } from "./store-memory";
import { createPgStore } from "./store-pg";
import type { UserRef } from "@/types/produk";

export interface StoreRef {
  /** Kode toko (sesi). */
  code: string;
  /** UUID toko; null pada mode demo. */
  uuid: string | null;
}

export interface Actor {
  id: string;
  name: string;
}

export type SaveFailReason = "conflict" | "not_found" | "funds" | "ad_in_use" | "owner_invalid" | "cycle" | "unknown_product" | "idem_conflict";
export type Saved<T> = { ok: true; value: T; replay?: boolean } | { ok: false; reason: SaveFailReason; detail?: string };

export interface UnmappedRow {
  variant: string | null;
  lines: number;
  orders: number;
  quantity: number;
  value: number;
  first: string;
  last: string;
}

export interface ProdukStore {
  /** Seluruh produk toko, urut indeks (product-N). */
  listProducts(s: StoreRef): Promise<ProductMeta[]>;
  saveProduct(s: StoreRef, next: ProductMeta, expectedRevision: number, actor: Actor): Promise<Saved<ProductMeta>>;
  listExperiments(s: StoreRef): Promise<ExperimentRecord[]>;
  getExperiment(s: StoreRef, code: string): Promise<ExperimentRecord | null>;
  createExperiment(s: StoreRef, input: ExperimentInput, idem: { key: string; hash: string }, actor: Actor): Promise<Saved<ExperimentRecord>>;
  /** Simpan hasil rencana (perubahan nilai atau peralihan status) bila revisi masih sama. */
  saveExperiment(s: StoreRef, next: ExperimentRecord, expectedRevision: number, o: { budget: number; actor: Actor }): Promise<Saved<ExperimentRecord>>;
  listUnmapped(s: StoreRef): Promise<UnmappedRow[]>;
  /** Pengguna yang boleh menjadi PIC (punya akses ke toko). */
  owners(s: StoreRef): Promise<UserRef[]>;
  /** Nama tampilan untuk ID pengguna. ID tak dikenal dilewati. */
  userNames(ids: readonly string[]): Promise<Map<string, string>>;
}

interface Holder {
  memory?: ReturnType<typeof createMemoryStore>;
  pg?: ProdukStore;
}
const g = globalThis as { __ngProduk?: Holder };

/** Mode demo memakai memori proses (tanpa PostgreSQL); test dan live memakai PostgreSQL. */
export function getProdukStore(): ProdukStore {
  const h = (g.__ngProduk ??= {});
  if (getEnv().mode === "demo") return (h.memory ??= createMemoryStore());
  return (h.pg ??= createPgStore());
}

/** Kembalikan data demo ke kondisi awal (hanya memori). */
export function resetProdukDemo(): void {
  const h = (g.__ngProduk ??= {});
  h.memory = undefined;
}
