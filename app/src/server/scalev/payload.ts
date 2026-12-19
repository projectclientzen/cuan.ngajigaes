// Pemetaan payload webhook/API Scalev ke model dalam. BENTUK PAYLOAD BELUM TERVALIDASI terhadap
// event nyata (lihat KONTRAK.md); semua pemetaan ada di berkas ini agar mudah diganti.
// Pesan galat tidak memuat nilai payload.
import { PayloadInvalidError } from "./errors";
import type {
  Envelope, EventClass, OrderSnapshot, OrderStatus, PaymentRowStatus, PaymentStatus, RefundStatus, SnapshotItem, SnapshotPayment, SnapshotRefund,
} from "./types";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

const TZ_RE = /(Z|[+-]\d{2}:?\d{2})$/i;

/** Waktu ISO-8601 dengan zona. Tanpa zona ditolak (tidak menebak WIB atau UTC). */
export function parseTime(v: unknown, field: string): Date | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string" || !TZ_RE.test(v.trim())) throw new PayloadInvalidError(`Waktu ${field} harus ISO-8601 dengan zona.`);
  const d = new Date(v.trim());
  if (Number.isNaN(d.getTime())) throw new PayloadInvalidError(`Waktu ${field} tidak valid.`);
  return d;
}

/** Rupiah bulat tak negatif. Angka desimal bernilai bulat ("150000.00") diterima, pecahan ditolak. */
export function parseRupiah(v: unknown, field: string): number | null {
  if (v === undefined || v === null || v === "") return null;
  let n: number;
  if (typeof v === "number") n = v;
  else if (typeof v === "string" && /^\d+(\.0+)?$/.test(v.trim())) n = Number(v.trim());
  else throw new PayloadInvalidError(`Nilai ${field} bukan rupiah bulat.`);
  if (!Number.isSafeInteger(n) || n < 0) throw new PayloadInvalidError(`Nilai ${field} bukan rupiah bulat tak negatif.`);
  return n;
}

function str(v: unknown, field: string, required = false): string | null {
  if (v === undefined || v === null || v === "") {
    if (required) throw new PayloadInvalidError(`Bidang ${field} wajib ada.`);
    return null;
  }
  if (typeof v === "string") return v.trim() || null;
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  throw new PayloadInvalidError(`Bidang ${field} bukan teks.`);
}

export const PAYMENT_STATUS: Record<string, PaymentStatus> = {
  unpaid: "unpaid", pending: "pending", waiting: "pending", paid: "paid", settled: "settled", failed: "failed", expired: "expired",
  refunded: "refunded", partial_refund: "partial_refund", partially_refunded: "partial_refund",
};
export const ORDER_STATUS: Record<string, OrderStatus> = {
  draft: "draft", pending: "pending", confirmed: "confirmed", shipped: "shipped", completed: "completed", cancelled: "cancelled",
  canceled: "cancelled", deleted: "deleted",
};
export const ROW_STATUS: Record<string, PaymentRowStatus> = {
  pending: "pending", unpaid: "pending", paid: "paid", settled: "settled", failed: "failed", expired: "expired", refunded: "refunded",
};
export const REFUND_STATUS: Record<string, RefundStatus> = {
  pending: "pending", requested: "pending", confirmed: "confirmed", completed: "confirmed", rejected: "rejected", declined: "rejected",
};

/** Status tak dikenal menjadi "unknown" (status belum pasti), bukan galat. */
export const mapPaymentStatus = (v: unknown): PaymentStatus | null => (v == null || v === "" ? null : (PAYMENT_STATUS[String(v).toLowerCase()] ?? "unknown"));
export const mapOrderStatus = (v: unknown): OrderStatus | null => (v == null || v === "" ? null : (ORDER_STATUS[String(v).toLowerCase()] ?? "unknown"));

/** Event order yang diproses. checkout_intent.* sengaja tidak: fitur belum tersedia sampai event terbukti. */
export const ORDER_KINDS = new Set([
  "order.created", "order.updated", "order.status_changed", "order.payment_status_changed", "order.deleted",
  "payment.received", "payment.failed", "order.refunded", "refund.confirmed",
]);

export function classifyKind(kind: string): EventClass {
  if (ORDER_KINDS.has(kind)) return "order";
  if (kind.startsWith("checkout_intent.")) return "ignored_checkout";
  return "ignored_other"; // mis. order.epayment_created: tidak menambah omzet
}

/** Amplop webhook: { event, unique_id, created_at, data }. */
export function parseEnvelope(body: unknown): Envelope {
  if (!isObj(body)) throw new PayloadInvalidError("Isi webhook bukan objek JSON.");
  const kind = str(body.event, "event", true)!;
  const uniqueId = str(body.unique_id, "unique_id", true)!;
  if (uniqueId.length > 200 || kind.length > 100) throw new PayloadInvalidError("Bidang event atau unique_id terlalu panjang.");
  const data = body.data;
  if (!isObj(data)) throw new PayloadInvalidError("Bidang data bukan objek.");
  const occurredAt = parseTime(body.created_at ?? body.occurred_at ?? body.timestamp, "created_at");
  return { kind, uniqueId, occurredAt, data };
}

function mapItems(v: unknown): SnapshotItem[] | null {
  if (v === undefined || v === null) return null;
  if (!Array.isArray(v)) throw new PayloadInvalidError("Bidang items bukan larik.");
  const seen = new Set<string>();
  return v.map((x, i) => {
    if (!isObj(x)) throw new PayloadInvalidError(`Item ${i} bukan objek.`);
    const line = str(x.line_id, `items[${i}].line_id`, true)!;
    if (seen.has(line)) throw new PayloadInvalidError("ID baris item ganda.");
    seen.add(line);
    const qty = typeof x.quantity === "number" ? x.quantity : Number(x.quantity);
    if (!Number.isInteger(qty) || qty <= 0) throw new PayloadInvalidError(`Jumlah item ${i} tidak valid.`);
    const net = parseRupiah(x.net, `items[${i}].net`);
    if (net === null) throw new PayloadInvalidError(`Nilai item ${i} wajib ada.`);
    return { line, variantId: str(x.variant_id, `items[${i}].variant_id`), qty, net };
  });
}

function mapPayment(v: unknown, orderPaidAt: Date | null): SnapshotPayment | null {
  if (v === undefined || v === null) return null;
  if (!isObj(v)) throw new PayloadInvalidError("Bidang payment bukan objek.");
  const status = ROW_STATUS[String(v.status ?? "").toLowerCase()] ?? "pending";
  return {
    externalId: str(v.id, "payment.id", true)!,
    amount: parseRupiah(v.amount, "payment.amount") ?? 0,
    status,
    method: str(v.method, "payment.method"),
    paidAt: parseTime(v.paid_at, "payment.paid_at") ?? (status === "paid" || status === "settled" ? orderPaidAt : null),
    settledAt: parseTime(v.settled_at, "payment.settled_at"),
  };
}

function mapRefund(v: unknown): SnapshotRefund | null {
  if (v === undefined || v === null) return null;
  if (!isObj(v)) throw new PayloadInvalidError("Bidang refund bukan objek.");
  const amount = parseRupiah(v.amount, "refund.amount");
  if (amount === null || amount <= 0) throw new PayloadInvalidError("Nilai refund wajib positif.");
  const linesRaw = v.lines;
  if (linesRaw !== undefined && !Array.isArray(linesRaw)) throw new PayloadInvalidError("Bidang refund.lines bukan larik.");
  const lines = (linesRaw ?? []).map((x: unknown, i: number) => {
    if (!isObj(x)) throw new PayloadInvalidError(`Baris refund ${i} bukan objek.`);
    const a = parseRupiah(x.amount, `refund.lines[${i}].amount`);
    if (a === null || a <= 0) throw new PayloadInvalidError(`Nilai baris refund ${i} wajib positif.`);
    return { line: str(x.line_id, `refund.lines[${i}].line_id`, true)!, amount: a };
  });
  return {
    externalRef: str(v.id, "refund.id", true)!,
    amount,
    status: REFUND_STATUS[String(v.status ?? "pending").toLowerCase()] ?? "pending",
    confirmedAt: parseTime(v.confirmed_at, "refund.confirmed_at"),
    evidenceRef: str(v.evidence, "refund.evidence"),
    paymentExternalId: str(v.payment_id, "refund.payment_id"),
    lines,
  };
}

/**
 * Data order (webhook `data` atau respons API baca) menjadi snapshot. `kind` hanya memberi nilai bawaan:
 * payment.received tanpa status = paid, payment.failed = failed, order.deleted = deleted.
 * payment.received berstatus paid tanpa paid_at memakai waktu kejadian event (asumsi, lihat KONTRAK.md).
 */
export function normalizeOrderData(data: Obj, opts: { kind?: string; occurredAt?: Date | null } = {}): OrderSnapshot {
  const externalId = str(data.order_id, "order_id", true)!;
  let paymentStatus = mapPaymentStatus(data.payment_status);
  let orderStatus = mapOrderStatus(data.order_status);
  const kind = opts.kind;
  if (kind === "payment.received") paymentStatus ??= "paid";
  if (kind === "payment.failed") paymentStatus ??= "failed";
  if (kind === "order.deleted") orderStatus = "deleted";

  let paidAt = parseTime(data.paid_at, "paid_at");
  const payment0 = isObj(data.payment) ? data.payment : null;
  paidAt ??= payment0 ? parseTime(payment0.paid_at, "payment.paid_at") : null;
  if (!paidAt && kind === "payment.received" && paymentStatus === "paid") paidAt = opts.occurredAt ?? null;

  const customerRaw = data.customer;
  let customer: OrderSnapshot["customer"] = null;
  if (customerRaw !== undefined && customerRaw !== null) {
    if (!isObj(customerRaw)) throw new PayloadInvalidError("Bidang customer bukan objek.");
    const cid = str(customerRaw.id, "customer.id");
    if (cid) customer = { externalId: cid, name: str(customerRaw.name, "customer.name") ?? "Pelanggan" };
  }

  const items = mapItems(data.items);
  const goodsNet = parseRupiah(data.goods_net, "goods_net");
  if (items && goodsNet !== null && items.reduce((a, i) => a + i.net, 0) !== goodsNet) {
    throw new PayloadInvalidError("Jumlah nilai item tidak sama dengan goods_net.");
  }

  const snap: OrderSnapshot = {
    externalId,
    orderedAt: parseTime(data.created_at, "created_at"),
    orderStatus,
    paymentStatus,
    paidAt,
    settledAt: parseTime(data.settled_at, "settled_at") ?? (payment0 ? parseTime(payment0.settled_at, "payment.settled_at") : null),
    goodsNet,
    invoiceTotal: parseRupiah(data.invoice_total, "invoice_total"),
    payRef: str(data.pay_ref, "pay_ref"),
    customer,
    items,
    payment: mapPayment(data.payment, paidAt),
    refund: mapRefund(data.refund),
    updatedAt: parseTime(data.updated_at, "updated_at"),
  };
  // payment.status memberi petunjuk status order bila order tidak melaporkannya
  if (snap.paymentStatus === null && snap.payment && ["paid", "settled", "failed", "expired"].includes(snap.payment.status)) snap.paymentStatus = snap.payment.status;
  return snap;
}
