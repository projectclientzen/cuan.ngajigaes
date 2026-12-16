// Sumber perubahan untuk aliran SSE. Dua implementasi: PostgreSQL (change_outbox + LISTEN) dan memori (mode demo).
import type { LiveKind } from "@/domain/live";

export interface RawChange {
  revision: number;
  kind: LiveKind;
}

export interface Bounds {
  /** Revisi tertua yang masih tersimpan; max + 1 bila tidak ada baris tersisa. */
  min: number;
  /** Revisi terakhir toko; 0 bila belum ada perubahan. */
  max: number;
}

export interface LiveSource {
  /** Kunci internal toko (uuid untuk PostgreSQL, kode untuk demo). null bila toko tidak dikenal. */
  resolveStore(code: string, uuidHint?: string): Promise<string | null>;
  bounds(store: string): Promise<Bounds>;
  /** Perubahan dengan revisi > after, berurutan menurut revisi. */
  since(store: string, after: number, limit: number): Promise<RawChange[]>;
  /**
   * Dipanggil saat ada perubahan baru untuk toko, atau sumber tersambung ulang (notifikasi mungkin terlewat).
   * Hanya "bangunkan": pelanggan membaca perubahan lewat `since`, jadi urutan dan kelengkapan tidak bergantung pada NOTIFY.
   */
  onWake(store: string, cb: () => void): () => void;
}
