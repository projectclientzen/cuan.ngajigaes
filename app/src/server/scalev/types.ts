// Model dalam (dinormalisasi) untuk order Scalev. Bentuk payload nyata Scalev BELUM tervalidasi;
// lapisan payload.ts memetakan payload ke model ini. Lihat KONTRAK.md.

export type OrderStatus = "draft" | "pending" | "confirmed" | "shipped" | "completed" | "cancelled" | "deleted" | "unknown";
export type PaymentStatus = "unpaid" | "pending" | "paid" | "settled" | "failed" | "expired" | "partial_refund" | "refunded" | "unknown";
export type PaymentRowStatus = "pending" | "paid" | "settled" | "failed" | "expired" | "refunded";
export type RefundStatus = "pending" | "confirmed" | "rejected";

export const PAID_ISH: readonly PaymentStatus[] = ["paid", "settled", "partial_refund", "refunded"];
export const isPaidIsh = (s: PaymentStatus): boolean => PAID_ISH.includes(s);

/** Urutan kemajuan status bayar order; dipakai menolak kemunduran dari event yang kurang baru. */
export const PAYMENT_RANK: Record<PaymentStatus, number> = {
  unknown: -1, unpaid: 0, pending: 1, failed: 2, expired: 2, paid: 3, settled: 4, partial_refund: 5, refunded: 6,
};
export const PAYMENT_ROW_RANK: Record<PaymentRowStatus, number> = { pending: 0, failed: 1, expired: 1, paid: 2, settled: 3, refunded: 4 };

export interface SnapshotItem {
  /** ID baris di sumber (unik per order). */
  line: string;
  /** ID varian Scalev; dipetakan lewat product_map. null/kosong = belum terpetakan. */
  variantId: string | null;
  qty: number;
  /** Nilai baris bersih (rupiah). */
  net: number;
}

export interface SnapshotPayment {
  externalId: string;
  amount: number;
  status: PaymentRowStatus;
  method: string | null;
  paidAt: Date | null;
  settledAt: Date | null;
}

export interface SnapshotRefund {
  externalRef: string;
  amount: number;
  status: RefundStatus;
  /** Waktu konfirmasi refund; menentukan bulan pengurangan. */
  confirmedAt: Date | null;
  evidenceRef: string | null;
  paymentExternalId: string | null;
  lines: { line: string; amount: number }[];
}

export interface SnapshotAttribution {
  utm: Record<string, string>;
  /** Kunci utm yang berasal dari query event_source_url, bukan bidang utm_*. */
  utmUrl?: string[];
  /** Cookie _fbc; waktu klik tertanam di nilainya. null = waktu klik tidak diketahui. */
  click: { ref: string; at: Date } | null;
  /** fbclid polos dari URL: tanpa waktu klik, disimpan untuk audit saja. */
  fbclid?: string;
}

/** Kondisi order pada satu momen. Nilai null = payload tidak melaporkan bidang itu. */
export interface OrderSnapshot {
  externalId: string;
  orderedAt: Date | null;
  orderStatus: OrderStatus | null;
  paymentStatus: PaymentStatus | null;
  paidAt: Date | null;
  settledAt: Date | null;
  goodsNet: number | null;
  invoiceTotal: number | null;
  payRef: string | null;
  /** phone: E.164; undefined = payload tanpa bidang nomor, null = bidang ada tetapi tidak valid. Jangan dicatat ke log. */
  customer: { externalId: string; name: string; phone?: string | null } | null;
  items: SnapshotItem[] | null;
  payment: SnapshotPayment | null;
  refund: SnapshotRefund | null;
  /** Fee payment gateway dan Scalev (rupiah). null/kosong = belum dilaporkan, bukan nol. */
  paymentFee?: number | null;
  scalevFee?: number | null;
  /** UTM dan cookie klik bila payload memuatnya. null/kosong = tidak dilaporkan. */
  attribution?: SnapshotAttribution | null;
  /** Nama kunci atribusi yang terlihat di payload (tanpa nilai). */
  attributionKeys?: string[];
  /** Nama bidang nomor telepon yang terlihat (tanpa nilai). */
  phoneKeys?: string[];
  /** Waktu pembaruan terakhir menurut sumber (API baca). */
  updatedAt: Date | null;
}

export const isComplete = (s: OrderSnapshot): boolean =>
  s.orderedAt !== null && s.goodsNet !== null && s.invoiceTotal !== null && s.items !== null;

export type EventClass = "order" | "ignored_checkout" | "ignored_other";

export interface Envelope {
  kind: string;
  uniqueId: string;
  occurredAt: Date | null;
  data: Record<string, unknown>;
}
