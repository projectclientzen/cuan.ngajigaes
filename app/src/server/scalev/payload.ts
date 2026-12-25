// Pemetaan payload webhook/API Scalev ke model dalam. BENTUK PAYLOAD BELUM TERVALIDASI terhadap
// event nyata (lihat KONTRAK.md); semua pemetaan ada di berkas ini agar mudah diganti.
// Pesan galat tidak memuat nilai payload.
import { PayloadInvalidError } from "./errors";
import { allocateProportional } from "../../domain/finance";
import { normalizePhoneId } from "../../domain/woowa/phone";
import type {
  Envelope, EventClass, OrderSnapshot, OrderStatus, PaymentRowStatus, PaymentStatus, RefundStatus, SnapshotAttribution, SnapshotItem, SnapshotPayment, SnapshotRefund,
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
  else if (typeof v === "string" && /^\d+(\.\d{1,2})?$/.test(v.trim())) {
    // Scalev nyata: teks uang selalu desimal titik 1-2 digit ("98000.00"). Tiga+ digit
    // setelah titik ("150.000") = pemisah ribuan → ambigu, tolak.
    if (/^\d{1,3}(\.\d{3})+$/.test(v.trim())) throw new PayloadInvalidError(`Nilai ${field} ambigu (pemisah ribuan?).`);
    n = Number(v.trim());
  } else throw new PayloadInvalidError(`Nilai ${field} bukan rupiah bulat.`);
  if (!Number.isSafeInteger(n) || n < 0) throw new PayloadInvalidError(`Nilai ${field} bukan rupiah bulat tak negatif.`);
  return n;
}

/** Rupiah dalam satuan sen; menerima desimal (mis. "20674.70"). null bila kosong. */
function parseSen(v: unknown, field: string): number | null {
  if (v === undefined || v === null || v === "") return null;
  let sen: number;
  if (typeof v === "number") sen = Math.round(v * 100);
  else if (typeof v === "string" && /^\d+(\.\d{1,2})?$/.test(v.trim())) {
    if (/^\d{1,3}(\.\d{3})+$/.test(v.trim())) throw new PayloadInvalidError(`Nilai ${field} ambigu (pemisah ribuan?).`);
    sen = Math.round(Number(v.trim()) * 100);
  } else throw new PayloadInvalidError(`Nilai ${field} bukan rupiah.`);
  if (!Number.isSafeInteger(sen) || sen < 0) throw new PayloadInvalidError(`Nilai ${field} bukan rupiah tak negatif.`);
  return sen;
}

/** Fee penyedia dibulatkan ke rupiah. Nilai cacat = null (tertunda): fee tidak boleh membuat order lunas terkarantina. */
function parseFee(v: unknown): number | null {
  try {
    const sen = parseSen(v, "fee");
    return sen === null ? null : Math.round(sen / 100);
  } catch {
    return null;
  }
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

/**
 * Bentuk `orderlines` Scalev NYATA (respons GET /v3/orders/{id}, diverifikasi 2026-12-19):
 * { id, quantity, variant, product_name, variant_sku, variant_price, discount, discount_code_discount, ... }.
 * Bentuk ini TIDAK sama dengan kontrak sintetis (`items`/`variant_id`/`net`); lihat KONTRAK.
 *  - line      = orderlines[].id
 *  - variantId = orderlines[].variant (angka, dipetakan ke product_map.external_variant_id)
 *  - qty       = quantity
 *  - net       = variant_price − discount − discount_code_discount (dibulatkan; lihat normalisasi di bawah).
 *                `discount` bisa berdesimal (mis. 20674.70) → dihitung dalam satuan sen agar tidak meleset.
 */
function mapOrderlines(v: unknown): SnapshotItem[] | null {
  if (v === undefined || v === null) return null;
  if (!Array.isArray(v)) throw new PayloadInvalidError("Bidang orderlines bukan larik.");
  const seen = new Set<string>();
  return v.map((x, i) => {
    if (!isObj(x)) throw new PayloadInvalidError(`Orderline ${i} bukan objek.`);
    const line = str(x.id, `orderlines[${i}].id`, true)!;
    if (seen.has(line)) throw new PayloadInvalidError("ID baris item ganda.");
    seen.add(line);
    const qty = typeof x.quantity === "number" ? x.quantity : Number(x.quantity);
    if (!Number.isInteger(qty) || qty <= 0) throw new PayloadInvalidError(`Jumlah orderline ${i} tidak valid.`);
    const price = parseSen(x.variant_price, `orderlines[${i}].variant_price`);
    if (price === null) throw new PayloadInvalidError(`Nilai orderline ${i} wajib ada.`);
    const disc = parseSen(x.discount, `orderlines[${i}].discount`) ?? 0;
    const discCode = parseSen(x.discount_code_discount, `orderlines[${i}].discount_code_discount`) ?? 0;
    const netSen = price - disc - discCode;
    if (netSen < 0) throw new PayloadInvalidError(`Nilai bersih orderline ${i} negatif.`);
    const net = Math.round(netSen / 100);
    return { line, variantId: str(x.variant, `orderlines[${i}].variant`), qty, net };
  });
}

function mapPayment(v: unknown, orderPaidAt: Date | null): SnapshotPayment | null {
  if (v === undefined || v === null) return null;
  if (!isObj(v)) throw new PayloadInvalidError("Bidang payment bukan objek.");
  // Status tak dikenal TIDAK diam-diam jadi "pending": ditolak agar order terkarantina, bukan
  // salah tercatat belum bayar. (temuan Fase 0: status refund/baris pembayaran berbahaya di-pending).
  const rawStatus = v.status;
  const status = rawStatus === null || rawStatus === undefined || rawStatus === "" ? "pending" : ROW_STATUS[String(rawStatus).toLowerCase()];
  if (!status) throw new PayloadInvalidError("Status pembayaran tidak dikenal.");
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
  const rawStatus = v.status;
  const status = rawStatus === null || rawStatus === undefined || rawStatus === "" ? "pending" : REFUND_STATUS[String(rawStatus).toLowerCase()];
  if (!status) throw new PayloadInvalidError("Status refund tidak dikenal.");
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
    status,
    confirmedAt: parseTime(v.confirmed_at, "refund.confirmed_at"),
    evidenceRef: str(v.evidence, "refund.evidence"),
    paymentExternalId: str(v.payment_id, "refund.payment_id"),
    lines,
  };
}

// Atribusi: bentuk pada payload order Scalev BELUM terbukti, jadi beberapa tempat diterima. Tidak pernah melempar:
// UTM yang cacat tidak boleh membuat order lunas terkarantina.
const UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "utm_id"] as const;
const NESTED_KEYS = ["utm", "utm_data", "utm_params", "attribution", "tracking", "metadata"] as const;
const FBC_RE = /^fb\.\d\.(\d{13})\.[\w-]{1,400}$/;

/**
 * Teks pendek. Angka di atas 2^53 sudah kehilangan digit saat JSON diurai, jadi ID seperti itu tidak dipercaya.
 * NUL dan surrogate tunggal (bisa muncul dari potongan emoji) ditolak jsonb, jadi dibuang.
 */
const utmText = (v: unknown): string | null => {
  if (typeof v === "number") return Number.isSafeInteger(v) ? String(v) : null;
  return typeof v === "string" ? v.trim().slice(0, 600).replace(/[\0\p{Surrogate}]/gu, "") || null : null;
};

/** Nama kunci (tanpa nilai) yang cocok pola: untuk memastikan bentuk payload nyata. */
function keyNames(o: unknown, re: RegExp, prefix = "", depth = 0): string[] {
  if (!isObj(o) || depth > 2) return [];
  return Object.entries(o).flatMap(([k, v]) => [
    ...(re.test(k) && /^[\w-]{1,40}$/.test(k) ? [prefix + k] : []),
    ...keyNames(v, re, `${prefix}${k.slice(0, 40)}.`, depth + 1),
  ]);
}
export const attributionKeys = (o: unknown): string[] => keyNames(o, /utm|fbc|fbclid|fbp|click|campaign|referr?er|source|attribution|tracking/i);
export const phoneKeys = (o: unknown): string[] => keyNames(o, /phone|telp|telepon|whatsapp|mobile|(^|_)(hp|wa)$/i);

// Bidang nomor pada payload order Scalev BELUM terbukti di contoh tersanitasi (hanya `customer.phone` disebut catatan
// hermes-scalev-nyata.md), jadi beberapa nama diterima.
const PHONE_FIELDS = ["phone", "phone_number", "whatsapp", "mobile"] as const;
const ADDRESS_KEYS = ["destination_address", "shipping_address"] as const;

/**
 * Nomor pembeli dalam E.164. undefined = tidak ada bidang nomor, null = ada tetapi tidak valid. Nomor alamat tujuan
 * (bisa milik penerima, bukan pembeli) hanya dipakai bila objek customer tidak membawa nomor. Tidak pernah melempar.
 */
function parsePhone(data: Obj, customer: Obj): string | null | undefined {
  for (const src of [[customer], ADDRESS_KEYS.map((k) => data[k])]) {
    const raw = src.flatMap((o) => (isObj(o) ? PHONE_FIELDS.map((f) => o[f]) : [])).filter((v) => (typeof v === "string" && v.trim() !== "") || Number.isSafeInteger(v));
    if (raw.length === 0) continue;
    // "+81..." akan dibaca normalizePhoneId sebagai seluler Indonesia tanpa kode negara: tolak kode negara lain.
    return raw.map((v) => String(v).trim()).filter((v) => !/^\+(?!62)/.test(v)).map((v) => normalizePhoneId(v)).find((v) => v !== null) ?? null;
  }
  return undefined;
}

/** Pembeli pada data order; null bila tidak ada ID (tanpa ID tidak ada kontak). */
export function parseCustomer(data: Obj): OrderSnapshot["customer"] {
  const c = data.customer;
  if (c === undefined || c === null) return null;
  if (!isObj(c)) throw new PayloadInvalidError("Bidang customer bukan objek.");
  const externalId = str(c.id, "customer.id");
  return externalId ? { externalId, name: str(c.name, "customer.name") ?? "Pelanggan", phone: parsePhone(data, c) } : null;
}

/**
 * Gabung dua bacaan atribusi. Per kunci: bidang utm_* (detail order) selalu menang atas query event_source_url,
 * apa pun urutan datangnya; sesama sumber, `utama` menang.
 */
export function mergeAttribution(utama: SnapshotAttribution | null | undefined, lain: SnapshotAttribution | null | undefined): SnapshotAttribution | null {
  if (!utama || !lain) return utama ?? lain ?? null;
  const utm = { ...lain.utm };
  const dariUrl = new Set(lain.utmUrl);
  for (const [k, v] of Object.entries(utama.utm)) {
    const url = utama.utmUrl?.includes(k) ?? false;
    if (url && k in utm && !dariUrl.has(k)) continue;
    utm[k] = v;
    if (url) dariUrl.add(k);
    else dariUrl.delete(k);
  }
  const fbclid = utama.fbclid ?? lain.fbclid;
  return { utm, ...(dariUrl.size > 0 ? { utmUrl: [...dariUrl].sort() } : {}), click: utama.click ?? lain.click, ...(fbclid ? { fbclid } : {}) };
}

export function parseAttribution(data: Obj): SnapshotAttribution | null {
  const utm: Record<string, string> = {};
  let click: SnapshotAttribution["click"] = null;
  let fbclid: string | null = null;
  const urls: string[] = [];
  const read = (o: Obj, short: boolean) => {
    for (const k of UTM_KEYS) {
      const v = utmText(o[k]) ?? (short ? utmText(o[k.slice(4)]) : null);
      if (v !== null) utm[k] ??= v;
    }
    fbclid ??= utmText(o.fbclid);
    if (typeof o.event_source_url === "string") urls.push(o.event_source_url);
    for (const k of ["_fbc", "fbc"]) {
      const ref = utmText(o[k]) === null ? null : String(o[k]).trim();
      const m = ref ? FBC_RE.exec(ref) : null;
      if (m) click ??= { ref: ref!, at: new Date(Number(m[1])) };
    }
  };
  read(data, false); // tingkat atas menang
  for (const k of NESTED_KEYS) {
    const o = data[k];
    if (!isObj(o)) continue;
    read(o, k.startsWith("utm"));
    if (isObj(o.utm)) read(o.utm, true);
  }
  // Webhook Scalev hanya membawa UTM di query URL halaman checkout. Bidang UTM eksplisit tetap menang.
  const utmUrl = new Set<string>();
  for (const raw of urls) {
    let query: URLSearchParams;
    try {
      query = new URL(raw).searchParams;
    } catch {
      continue;
    }
    for (const k of UTM_KEYS) {
      const v = utmText(query.get(k));
      if (v === null || k in utm) continue;
      utm[k] = v;
      utmUrl.add(k);
    }
    fbclid ??= utmText(query.get("fbclid"));
  }
  return Object.keys(utm).length > 0 || click || fbclid ? { utm, ...(utmUrl.size > 0 ? { utmUrl: [...utmUrl].sort() } : {}), click, ...(fbclid ? { fbclid } : {}) } : null;
}

/**
 * Data order (webhook `data` atau respons API baca) menjadi snapshot. `kind` hanya memberi nilai bawaan:
 * payment.received tanpa status = paid, payment.failed = failed, order.deleted = deleted.
 * payment.received berstatus paid tanpa paid_at memakai waktu kejadian event (asumsi, lihat KONTRAK.md).
 */
export function normalizeOrderData(data: Obj, opts: { kind?: string; occurredAt?: Date | null } = {}): OrderSnapshot {
  const externalId = str(data.order_id, "order_id", true)!;
  let paymentStatus = mapPaymentStatus(data.payment_status);
  let orderStatus = mapOrderStatus(data.order_status ?? data.status);
  const kind = opts.kind;
  if (kind === "payment.received") paymentStatus ??= "paid";
  if (kind === "payment.failed") paymentStatus ??= "failed";
  if (kind === "order.deleted") orderStatus = "deleted";

  let paidAt = parseTime(data.paid_at, "paid_at") ?? parseTime(data.paid_time, "paid_time");
  const payment0 = isObj(data.payment) ? data.payment : null;
  paidAt ??= payment0 ? parseTime(payment0.paid_at, "payment.paid_at") : null;
  if (!paidAt && kind === "payment.received" && paymentStatus === "paid") paidAt = opts.occurredAt ?? null;

  const customer = parseCustomer(data);

  const items = mapItems(data.items) ?? mapOrderlines(data.orderlines);
  // Scalev nyata: `gross_revenue` = `net_revenue` + `other_income` (mis. "Biaya Payment (QRIS)").
  // Omzet barang yang dipakai dashboard = net_revenue. `invoice_total` = gross_revenue.
  const goodsNet = parseRupiah(data.goods_net, "goods_net") ?? parseRupiah(data.net_revenue, "net_revenue") ?? parseRupiah(data.gross_revenue, "gross_revenue");
  const invoiceTotal = parseRupiah(data.invoice_total, "invoice_total") ?? parseRupiah(data.gross_revenue, "gross_revenue");
  // Scalev nyata: gross_revenue sudah termasuk pengurangan unique_code_discount (kode unik QRIS/VA).
  // Jadi jumlah item bisa lebih besar dari goods_net bila unique_code_discount>0.
  const uniqueDiscount = parseRupiah(data.unique_code_discount, "unique_code_discount") ?? 0;
  if (items && goodsNet !== null && items.reduce((a, i) => a + i.net, 0) - uniqueDiscount !== goodsNet) {
    throw new PayloadInvalidError("Jumlah nilai item tidak sama dengan goods_net.");
  }
  // DB mewajibkan sum(line_net) == goods_net (trigger ng_check_order_items_total). Alokasikan
  // unique_code_discount secara proporsional ke item agar jumlahnya tetap goods_net.
  let itemsFinal: SnapshotItem[] | null = items;
  if (items && uniqueDiscount > 0) {
    const alloc = allocateProportional(uniqueDiscount, items.map((i, idx) => ({ key: idx, weight: i.net })));
    itemsFinal = items.map((i, idx) => ({ ...i, net: i.net - (alloc.get(idx) ?? 0) }));
  }

  const snap: OrderSnapshot = {
    externalId,
    orderedAt: parseTime(data.created_at, "created_at") ?? parseTime(data.draft_time, "draft_time"),
    orderStatus,
    paymentStatus,
    paidAt,
    settledAt: parseTime(data.settled_at, "settled_at") ?? (payment0 ? parseTime(payment0.settled_at, "payment.settled_at") : null) ?? parseTime(data.settled_time, "settled_time"),
    goodsNet,
    invoiceTotal,
    payRef: str(data.pay_ref, "pay_ref"),
    customer,
    items: itemsFinal,
    payment: mapPayment(data.payment, paidAt),
    refund: mapRefund(data.refund),
    paymentFee: parseFee(data.payment_fee),
    scalevFee: parseFee(data.scalev_fee),
    attribution: parseAttribution(data),
    attributionKeys: attributionKeys(data),
    phoneKeys: phoneKeys(data),
    updatedAt: parseTime(data.updated_at, "updated_at") ?? parseTime(data.last_updated_at, "last_updated_at"),
  };
  // payment.status memberi petunjuk status order bila order tidak melaporkannya
  if (snap.paymentStatus === null && snap.payment && ["paid", "settled", "failed", "expired"].includes(snap.payment.status)) snap.paymentStatus = snap.payment.status;
  return snap;
}
