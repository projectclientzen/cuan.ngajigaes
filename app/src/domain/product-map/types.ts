// Peta Produk: tema, versi dan anak tangga (spesifikasi 2026-12-22 bagian 3). Murni, dipakai demo dan PostgreSQL.

export const OFFER_KINDS = ["upsell", "cross_sell"] as const;
export type OfferKind = (typeof OFFER_KINDS)[number];
export const OFFER_KIND_LABEL: Record<OfferKind, string> = { upsell: "Upsell", cross_sell: "Cross-sell" };

export type ThemeStatus = "draft" | "active" | "archived";
export const THEME_STATUS_LABEL: Record<ThemeStatus, string> = { draft: "Draf", active: "Aktif", archived: "Diarsipkan" };

export interface Rung {
  /** ID anak tangga pada satu versi. */
  id: string;
  /** Sama di semua versi: identitas anak tangga dan pemutus seri "dibuat lebih dulu". */
  key: string;
  source: string;
  target: string;
  kind: OfferKind;
  delayHours: number;
  validHours: number;
  /** 1 = tertinggi. */
  priority: number;
  templateKey: string | null;
  templateVersion: number | null;
  active: boolean;
  createdAt: Date;
}

export interface MapVersion {
  id: string;
  version: number;
  status: "draft" | "active" | "superseded";
  publishedAt: Date | null;
  rungs: Rung[];
}

export interface Theme {
  id: string;
  name: string;
  status: ThemeStatus;
  versions: MapVersion[];
}

/** Alasan penutupan yang dipakai perencana (ikut menentukan apakah dihitung sebagai penolakan). */
export const CLOSE_REASON = {
  stop: "Pelanggan minta berhenti (STOP)",
  refund: "Order asal direfund",
  expired: "Kedaluwarsa",
  owned: "Produk sudah dimiliki",
  noLadder: "Tidak ada tangga untuk produk ini",
  queueDone: "Antrean tawaran selesai",
  refused: "Pernah ditolak pelanggan",
  refundedTarget: "Produk tujuan pernah direfund",
  noConsent: "Tidak ada izin promosi",
  duplicate: "Tawaran serupa sudah pernah dibuat",
} as const;

/** Penolakan manual dianggap masih berlaku selama ini. */
export const REFUSAL_DAYS = 90;
