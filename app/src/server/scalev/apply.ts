// Penerapan perubahan order Scalev ke tabel transaksi. Dipakai bersama oleh worker inbox (webhook) dan
// rekonsiliasi/backfill supaya satu aturan berlaku untuk semua jalur (ERD 9 dan 10: "webhook dan histori API
// berbagi kunci transaksi").
//
// Aturan inti:
//  - Satu transaksi per order/event: kunci baris order (FOR UPDATE), upsert order/item/pembayaran/refund,
//    revisi outbox dan penanda event 'applied' commit atau batal bersama.
//  - paid_at = coalesce(paid_at, baru): penjualan dihitung sekali pada pembayaran pertama. Settled/pencairan
//    hanya memutakhirkan status dan settled_at, tidak memindahkan bulan pendapatan.
//  - Event yang kejadiannya lebih lama dari orders.last_event_at tidak menimpa status/nilai (event terbalik),
//    tetapi fakta monoton (paid_at, settled_at, baris pembayaran/refund yang belum ada) tetap digabung.
//  - Status tak dikenal ('unknown') dan kemunduran status dari lunas tidak diterapkan; order masuk antrean
//    pemeriksaan (reconcile/order.verify).
//  - Pekerjaan pascapembelian dibuat saat paid pertama dari webhook, atau dari rekonsiliasi bila paid_at tidak
//    lebih tua dari batas usia (RECONCILE_POSTPURCHASE_MAX_AGE_HOURS, bawaan 24 jam; keputusan pemilik 16 Des 2026).
//    Backfill tidak pernah membuatnya. Kunci dedupe sama (postpurchase:<orderId>) sehingga webhook susulan tidak menggandakan.
//  - Refund dihitung menurut waktu konfirmasi (refunds.refunded_at) dan hanya bila ada bukti.
import type { Pool } from "pg";
import { audit } from "../audit";
import { attributeOrderTx, recordOrderTouch } from "../meta/attribution";
import { enqueue } from "../db/jobs";
import { getEnv } from "../env";
import { appendOutbox, type OutboxKind } from "../db/outbox";
import { maybeOne, rows, withTxRetry, type Queryable } from "../db/tx";
import { DetailUnavailableError, PayloadInvalidError, safeErrorMessage } from "./errors";
import { classifyKind, normalizeOrderData, parseEnvelope, mergeAttribution } from "./payload";
import { saveOrderPhone } from "./phone";
import type { ScalevReadClient } from "./read-client";
import {
  isComplete, isPaidIsh, PAYMENT_RANK, PAYMENT_ROW_RANK,
  type OrderSnapshot, type OrderStatus, type PaymentRowStatus, type PaymentStatus, type RefundStatus,
} from "./types";

export type Origin = "webhook" | "reconcile" | "backfill";

/** Perubahan yang memengaruhi laporan uang/status. Fee, pencairan order, kontak dan atribusi tidak termasuk. */
export type AlasanSelisih = "baru" | "status" | "bayar" | "refund" | "item" | "total" | "lain";

export interface ApplyInput {
  storeUuid: string;
  snapshot: OrderSnapshot;
  /** Waktu kejadian (occurred_at event, atau updated_at dari API baca). */
  eventTime: Date;
  origin: Origin;
  /** event_inbox.id bila berasal dari webhook. */
  eventId: string | null;
  /** Jam sekarang (uji). Bawaan new Date(). */
  now?: () => Date;
  /** Batas usia pascapembelian untuk origin reconcile (jam). Bawaan dari env. */
  postpurchaseMaxAgeHours?: number;
}

export interface ApplyResult {
  orderId: string;
  created: boolean;
  /** Perubahan bisnis (bukan sekadar kemajuan last_event_at). */
  changed: boolean;
  /** Alasan utama bila perubahan memengaruhi laporan (rekonsiliasi: webhook seharusnya sudah membawanya); null = tidak. */
  selisih: AlasanSelisih | null;
  /** Jejak atribusi dibuat atau diperbarui. */
  atribusi: boolean;
  /** Kontak ditautkan atau nomor HP disimpan. */
  kontak: boolean;
  paidFirst: boolean;
  /** Revisi outbox yang ditulis. */
  revisions: number;
  kinds: OutboxKind[];
  /** Catatan konflik/status belum pasti (tanpa PII) untuk event_inbox.last_error. */
  note: string | null;
}

interface OrderRow {
  id: string;
  contact_id: string | null;
  ordered_at: Date;
  order_status: OrderStatus;
  payment_status: PaymentStatus;
  paid_at: Date | null;
  settled_at: Date | null;
  goods_net: string;
  invoice_total: string;
  pay_ref: string | null;
  last_event_at: Date | null;
  payment_fee: string | null;
  scalev_fee: string | null;
}

const ORDER_COLS = "id::text, contact_id::text, ordered_at, order_status, payment_status, paid_at, settled_at, goods_net::text, invoice_total::text, pay_ref, last_event_at, payment_fee::text, scalev_fee::text";

const lockOrder = (tx: Queryable, storeUuid: string, externalId: string) =>
  maybeOne<OrderRow>(tx, `select ${ORDER_COLS} from orders where store_id = $1 and external_id = $2 for update`, [storeUuid, externalId]);

function resolvePaymentStatus(cur: PaymentStatus, next: PaymentStatus | null, created: boolean, stale: boolean): { status: PaymentStatus; conflict: string | null } {
  if (created) return { status: next ?? "unpaid", conflict: next === "unknown" ? "status_bayar_tidak_pasti" : null };
  if (next === null || next === cur) return { status: cur, conflict: null };
  if (next === "unknown") return { status: cur, conflict: "status_bayar_tidak_pasti" };
  if (stale) return { status: cur, conflict: !isPaidIsh(cur) && PAYMENT_RANK[next] > PAYMENT_RANK[cur] ? "status_bayar_event_lama_bertentangan" : null };
  if (isPaidIsh(cur)) {
    if (isPaidIsh(next)) return { status: PAYMENT_RANK[next] >= PAYMENT_RANK[cur] ? next : cur, conflict: null };
    return { status: cur, conflict: "status_bayar_mundur_dari_lunas" };
  }
  return { status: next, conflict: null };
}

function resolveOrderStatus(cur: OrderStatus, next: OrderStatus | null, created: boolean, stale: boolean): { status: OrderStatus; conflict: string | null } {
  if (created) return { status: next ?? "pending", conflict: next === "unknown" ? "status_order_tidak_pasti" : null };
  if (next === null || stale || next === cur) return { status: cur, conflict: null };
  if (next === "unknown") return { status: cur, conflict: "status_order_tidak_pasti" };
  return { status: next, conflict: null };
}

const eq = (a: Date | null, b: Date | null) => (a === null || b === null ? a === b : a.getTime() === b.getTime());

async function ensureContact(tx: Queryable, storeUuid: string, customer: { externalId: string; name: string }): Promise<string> {
  const r = await maybeOne<{ id: string }>(
    tx,
    `with ins as (
       insert into contacts (store_id, external_id, display_name) values ($1, $2, $3)
       on conflict (store_id, external_id) do nothing returning id
     )
     select id::text from ins union all select id::text from contacts where store_id = $1 and external_id = $2 limit 1`,
    [storeUuid, customer.externalId, customer.name.slice(0, 200)],
  );
  return r!.id;
}

/** Terapkan satu snapshot order dalam transaksi pemanggil (WAJIB sudah BEGIN). */
export async function applySnapshot(tx: Queryable, input: ApplyInput): Promise<ApplyResult> {
  const { storeUuid, snapshot: s, eventTime, origin, eventId } = input;
  const conflicts: string[] = [];

  let row = await lockOrder(tx, storeUuid, s.externalId);
  let created = false;
  if (!row) {
    if (!isComplete(s)) throw new DetailUnavailableError();
    const ins = await maybeOne<{ id: string }>(
      tx,
      `insert into orders (store_id, external_id, ordered_at, order_status, payment_status, goods_net, invoice_total, pay_ref, fee_expected)
       values ($1, $2, $3, 'pending', 'unpaid', $4, $5, $6, true)
       on conflict (store_id, external_id) do nothing returning id::text`,
      [storeUuid, s.externalId, s.orderedAt, s.goodsNet, s.invoiceTotal, s.payRef],
    );
    created = ins !== null;
    row = await lockOrder(tx, storeUuid, s.externalId);
    if (!row) throw new Error("Order tidak dapat dikunci setelah dibuat.");
  }

  const stale = !created && row.last_event_at !== null && eventTime.getTime() < row.last_event_at.getTime();
  const applyFields = !stale;

  const pay = resolvePaymentStatus(row.payment_status, s.paymentStatus, created, stale);
  const ord = resolveOrderStatus(row.order_status, s.orderStatus, created, stale);
  if (pay.conflict) conflicts.push(pay.conflict);
  if (ord.conflict) conflicts.push(ord.conflict);

  // ---- nilai dan item
  let goodsNet = Number(row.goods_net);
  let invoiceTotal = Number(row.invoice_total);
  let orderedAt = row.ordered_at;
  let payRef = row.pay_ref;
  let itemsChanged = false;
  let itemsMoney = false;
  if (applyFields) {
    const existingSum = s.items === null && s.goodsNet !== null
      ? (await maybeOne<{ n: string; c: string }>(tx, "select coalesce(sum(line_net),0)::text as n, count(*)::text as c from order_items where order_id = $1", [row.id]))
      : null;
    if (existingSum && Number(existingSum.c) > 0 && Number(existingSum.n) !== s.goodsNet) {
      conflicts.push("jumlah_berubah_tanpa_item");
    } else {
      if (s.goodsNet !== null) goodsNet = s.goodsNet;
      if (s.invoiceTotal !== null) invoiceTotal = s.invoiceTotal;
    }
    if (s.orderedAt) orderedAt = s.orderedAt;
    if (s.payRef) payRef = s.payRef;
    if (s.items !== null) {
      const sum = s.items.reduce((a, i) => a + i.net, 0);
      if (sum !== goodsNet) throw new PayloadInvalidError("Jumlah nilai item tidak sama dengan goods_net order.");
      const sebelum = await sidikItem(tx, row.id);
      itemsChanged = await upsertItems(tx, storeUuid, row.id, s.items);
      // Pemetaan produk yang baru ada mengubah baris item tanpa mengubah nilainya.
      itemsMoney = itemsChanged && sebelum !== (await sidikItem(tx, row.id));
    }
  }

  // ---- kontak
  let contactId = row.contact_id;
  if (!contactId && s.customer) contactId = await ensureContact(tx, storeUuid, s.customer);
  // Nomor pembeli: dicocokkan dengan balasan dan STOP WooWa. Tidak menambah revisi outbox (bukan selisih rekonsiliasi).
  let phoneSaved = false;
  if (contactId && s.customer?.phone) {
    phoneSaved = await saveOrderPhone(tx, { storeUuid, contactId, customerId: s.customer.externalId, e164: s.customer.phone, restore: created });
  }

  // ---- pembayaran (fakta; baris pembayaran dikunci menurut ID penyedia)
  let paymentChanged = false;
  if (s.payment) paymentChanged = await upsertPayment(tx, storeUuid, row.id, s.payment, stale);

  // ---- refund (fakta berkunci external_ref; transisi monoton)
  let refundChanged = false;
  let finalPay = pay.status;
  if (s.refund) {
    refundChanged = await upsertRefund(tx, storeUuid, row.id, s.refund);
  }
  const refunded = await maybeOne<{ n: string }>(tx, "select coalesce(sum(amount), 0)::text as n from refunds where order_id = $1 and status = 'confirmed'", [row.id]);
  const refundSum = Number(refunded?.n ?? 0);
  if (refundSum > 0 && isPaidIsh(finalPay)) {
    const target: PaymentStatus = refundSum >= goodsNet ? "refunded" : "partial_refund";
    if (PAYMENT_RANK[target] > PAYMENT_RANK[finalPay] || (finalPay === "partial_refund" && target === "refunded")) finalPay = target;
  }

  // ---- paid_at sekali, settled_at fakta
  const paidAt = row.paid_at ?? (isPaidIsh(finalPay) ? s.paidAt : null);
  const settledAt = row.settled_at ?? s.settledAt;
  if (isPaidIsh(finalPay) && paidAt === null) conflicts.push("waktu_bayar_belum_diketahui");
  if (s.paidAt && !isPaidIsh(finalPay) && row.paid_at === null) conflicts.push("waktu_bayar_tanpa_status_lunas");

  const paidFirst = (created || !isPaidIsh(row.payment_status)) && isPaidIsh(finalPay);
  const lastEventAt = row.last_event_at === null || eventTime.getTime() > row.last_event_at.getTime() ? eventTime : row.last_event_at;

  // fee: nilai baru menggantikan yang lama, event basi hanya mengisi yang masih kosong, ketiadaan tidak menghapus.
  const nextFee = (cur: string | null, next: number | null | undefined): number | null =>
    next == null || (stale && cur !== null) ? (cur === null ? null : Number(cur)) : next;
  const paymentFee = nextFee(row.payment_fee, s.paymentFee);
  const scalevFee = nextFee(row.scalev_fee, s.scalevFee);

  const feeChanged =
    paymentFee !== (row.payment_fee === null ? null : Number(row.payment_fee)) ||
    scalevFee !== (row.scalev_fee === null ? null : Number(row.scalev_fee));
  const totalChanged = goodsNet !== Number(row.goods_net) || invoiceTotal !== Number(row.invoice_total);
  const bizChanged =
    created ||
    ord.status !== row.order_status ||
    finalPay !== row.payment_status ||
    !eq(paidAt, row.paid_at) ||
    !eq(settledAt, row.settled_at) ||
    totalChanged ||
    !eq(orderedAt, row.ordered_at) ||
    payRef !== row.pay_ref ||
    contactId !== row.contact_id ||
    itemsChanged ||
    feeChanged;
  const selisih: AlasanSelisih | null = created ? "baru"
    : refundChanged ? "refund"
    : ord.status !== row.order_status ? "status"
    : finalPay !== row.payment_status || !eq(paidAt, row.paid_at) || paymentChanged ? "bayar"
    : itemsMoney ? "item"
    : totalChanged ? "total"
    : !eq(orderedAt, row.ordered_at) ? "lain" // tanggal order memindahkan angka antar hari
    : null;

  if (bizChanged || !eq(lastEventAt, row.last_event_at)) {
    await tx.query(
      `update orders set order_status = $2, payment_status = $3, paid_at = coalesce(paid_at, $4), settled_at = coalesce(settled_at, $5),
              goods_net = $6, invoice_total = $7, ordered_at = $8, pay_ref = $9, contact_id = $10, last_event_at = $11,
              payment_fee = $12, scalev_fee = $13, fee_expected = true
        where id = $1`,
      [row.id, ord.status, finalPay, paidAt, settledAt, goodsNet, invoiceTotal, orderedAt, payRef, contactId, lastEventAt, paymentFee, scalevFee],
    );
  }

  // ---- pekerjaan lanjutan: pascapembelian dari webhook, atau rekonsiliasi dalam batas usia; verifikasi bila ragu
  if (paidFirst && origin !== "backfill") {
    let allow = origin === "webhook";
    if (origin === "reconcile") {
      const maxHours = input.postpurchaseMaxAgeHours ?? getEnv().reconcilePostpurchaseMaxAgeHours;
      const ageHours = paidAt ? ((input.now ?? (() => new Date()))().getTime() - paidAt.getTime()) / 3_600_000 : null;
      allow = ageHours !== null && ageHours <= maxHours;
      if (!allow) {
        await audit(tx, {
          action: "postpurchase.skipped_age", entity: "order", entityId: row.id, storeUuid,
          reason: ageHours === null ? "waktu_bayar_tidak_diketahui" : "usia_order_melebihi_batas",
          after: { origin, age_hours: ageHours === null ? null : Math.floor(ageHours), max_age_hours: maxHours },
        });
      }
    }
    if (allow) {
      await enqueue(tx, {
        queue: "outbox", kind: "order.postpurchase", storeId: storeUuid,
        payload: { orderId: row.id, externalId: s.externalId },
        dedupeKey: `postpurchase:${row.id}`,
      });
    }
  }
  if (conflicts.length > 0 && origin === "webhook") {
    await enqueue(tx, {
      queue: "reconcile", kind: "order.verify", storeId: storeUuid,
      payload: { externalId: s.externalId, reason: conflicts[0] },
      dedupeKey: `verify:${row.id}:${eventId ?? eventTime.getTime()}`,
    });
  }

  // ---- revisi outbox (satu per jenis yang berubah; tanpa revisi bila tidak ada perubahan bisnis)
  const kinds: OutboxKind[] = [];
  if (bizChanged) kinds.push("order");
  if (paymentChanged) kinds.push("payment");
  if (refundChanged) kinds.push("refund");
  for (const k of kinds) await appendOutbox(tx, storeUuid, k, s.externalId, eventId);

  // ---- atribusi: satu jejak per order, lalu klasifikasi ulang (paid_at bisa mengubah kelas). Tanpa jejak = dilewati.
  const touch = await recordOrderTouch(tx, { storeId: storeUuid, orderId: row.id, orderedAt, attribution: s.attribution ?? null });
  if (touch !== "kosong") await attributeOrderTx(tx, storeUuid, row.id);

  return {
    orderId: row.id,
    created,
    changed: kinds.length > 0,
    selisih,
    atribusi: touch === "baru" || touch === "diperbarui",
    kontak: contactId !== row.contact_id || phoneSaved,
    paidFirst,
    revisions: kinds.length,
    kinds,
    note: conflicts.length ? conflicts.join(",") : null,
  };
}

const sidikItem = async (tx: Queryable, orderId: string): Promise<string> =>
  JSON.stringify(await rows(tx, "select external_line, qty, line_net::text, external_variant_id from order_items where order_id = $1 order by external_line", [orderId]));

async function upsertItems(tx: Queryable, storeUuid: string, orderId: string, items: NonNullable<OrderSnapshot["items"]>): Promise<boolean> {
  let changed = false;
  const variantIds = [...new Set(items.map((i) => i.variantId).filter((v): v is string => !!v))];
  const map = new Map<string, string>();
  if (variantIds.length) {
    for (const r of await rows<{ external_variant_id: string; product_id: string }>(
      tx, "select external_variant_id, product_id::text from product_map where store_id = $1 and external_variant_id = any($2)", [storeUuid, variantIds])) {
      map.set(r.external_variant_id, r.product_id);
    }
  }
  for (const it of items) {
    const r = await tx.query(
      `insert into order_items (store_id, order_id, product_id, external_line, qty, line_net, external_variant_id)
       values ($1, $2, $3, $4, $5, $6, $7)
       on conflict (order_id, external_line) do update
         set product_id = excluded.product_id, qty = excluded.qty, line_net = excluded.line_net, external_variant_id = excluded.external_variant_id
       where (order_items.product_id, order_items.qty, order_items.line_net, order_items.external_variant_id) is distinct from (excluded.product_id, excluded.qty, excluded.line_net, excluded.external_variant_id)
       returning id`,
      [storeUuid, orderId, it.variantId ? (map.get(it.variantId) ?? null) : null, it.line, it.qty, it.net, it.variantId],
    );
    if ((r.rowCount ?? 0) > 0) changed = true;
  }
  const del = await tx.query(
    `delete from order_items oi where oi.order_id = $1 and oi.external_line <> all($2::text[])
        and not exists (select 1 from refund_lines rl where rl.item_id = oi.id)`,
    [orderId, items.map((i) => i.line)],
  );
  return changed || (del.rowCount ?? 0) > 0;
}

async function upsertPayment(tx: Queryable, storeUuid: string, orderId: string, p: NonNullable<OrderSnapshot["payment"]>, stale: boolean): Promise<boolean> {
  const cur = await maybeOne<{ id: string; amount: string; status: PaymentRowStatus; method: string | null; paid_at: Date | null; settled_at: Date | null }>(
    tx,
    "select id::text, amount::text, status, method, paid_at, settled_at from payments where order_id = $1 and external_payment_id = $2 for update",
    [orderId, p.externalId],
  );
  if (!cur) {
    await tx.query(
      `insert into payments (store_id, order_id, external_payment_id, amount, status, method, paid_at, settled_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [storeUuid, orderId, p.externalId, p.amount, p.status, p.method, p.paidAt, p.settledAt],
    );
    return true;
  }
  const bothPaid = PAYMENT_ROW_RANK[cur.status] >= 2 && PAYMENT_ROW_RANK[p.status] >= 2;
  const status = bothPaid ? (PAYMENT_ROW_RANK[p.status] >= PAYMENT_ROW_RANK[cur.status] ? p.status : cur.status) : stale ? cur.status : p.status;
  const amount = stale ? Number(cur.amount) : p.amount;
  const method = stale ? cur.method : (p.method ?? cur.method);
  const paidAt = cur.paid_at ?? p.paidAt;
  const settledAt = cur.settled_at ?? p.settledAt;
  if (status === cur.status && amount === Number(cur.amount) && method === cur.method && eq(paidAt, cur.paid_at) && eq(settledAt, cur.settled_at)) return false;
  await tx.query("update payments set status = $2, amount = $3, method = $4, paid_at = $5, settled_at = $6 where id = $1", [cur.id, status, amount, method, paidAt, settledAt]);
  return true;
}

async function upsertRefund(tx: Queryable, storeUuid: string, orderId: string, r: NonNullable<OrderSnapshot["refund"]>): Promise<boolean> {
  // Tanpa bukti dan waktu konfirmasi, refund tidak boleh mengurangi nilai: tetap pending.
  const next: RefundStatus = r.status === "confirmed" && !(r.evidenceRef && r.confirmedAt) ? "pending" : r.status;
  const payment = r.paymentExternalId
    ? await maybeOne<{ id: string }>(tx, "select id::text from payments where order_id = $1 and external_payment_id = $2", [orderId, r.paymentExternalId])
    : null;
  const cur = await maybeOne<{ id: string; status: RefundStatus; amount: string; refunded_at: Date | null; evidence_ref: string | null }>(
    tx,
    "select id::text, status, amount::text, refunded_at, evidence_ref from refunds where order_id = $1 and external_ref = $2 for update",
    [orderId, r.externalRef],
  );
  let refundId: string;
  let changed = false;
  const settle = next === "confirmed";
  if (!cur) {
    const ins = await maybeOne<{ id: string }>(
      tx,
      `insert into refunds (store_id, order_id, payment_id, external_ref, amount, refunded_at, status, evidence_ref)
       values ($1, $2, $3, $4, $5, $6, $7, $8) returning id::text`,
      [storeUuid, orderId, payment?.id ?? null, r.externalRef, r.amount, settle ? r.confirmedAt : null, next, settle ? r.evidenceRef : null],
    );
    refundId = ins!.id;
    changed = true;
  } else {
    refundId = cur.id;
    if (cur.status === "confirmed") return false; // sudah terkonfirmasi: waktu, bukti dan nilai tidak digeser
    if (next !== cur.status || (next === "confirmed" && !cur.refunded_at) || Number(cur.amount) !== r.amount) {
      await tx.query(
        "update refunds set status = $2, amount = $3, refunded_at = $4, evidence_ref = $5, payment_id = coalesce(payment_id, $6) where id = $1",
        [cur.id, next, r.amount, settle ? r.confirmedAt : null, settle ? r.evidenceRef : null, payment?.id ?? null],
      );
      changed = true;
    }
  }
  if (r.lines.length && next !== "rejected") {
    const items = await rows<{ id: string; external_line: string }>(
      tx, "select id::text, external_line from order_items where order_id = $1 and external_line = any($2)", [orderId, r.lines.map((l) => l.line)]);
    const byLine = new Map(items.map((i) => [i.external_line, i.id]));
    for (const l of r.lines) {
      const itemId = byLine.get(l.line);
      if (!itemId) continue;
      const ins = await tx.query(
        `insert into refund_lines (store_id, order_id, refund_id, item_id, amount) values ($1, $2, $3, $4, $5)
         on conflict (refund_id, item_id) do update set amount = excluded.amount where refund_lines.amount <> excluded.amount
         returning id`,
        [storeUuid, orderId, refundId, itemId, l.amount],
      );
      if ((ins.rowCount ?? 0) > 0) changed = true;
    }
  }
  return changed;
}

// ---------------------------------------------------------------------------------------------
// Event inbox

export interface ApplyDeps {
  now?: () => Date;
  /** Klien baca untuk koneksi event (dipanggil di luar transaksi, hanya bila payload kurang lengkap). */
  readClientFor?: (connectionId: string) => Promise<ScalevReadClient>;
  /** Titik suntik uji: dipanggil tepat sebelum commit (mis. simulasi proses mati). */
  hooks?: { beforeCommit?: (tx: Queryable) => Promise<void> };
}

export interface InboxOutcome {
  status: "applied" | "skipped" | "ignored" | "quarantined";
  revisions: number;
  note: string | null;
  paidFirst?: boolean;
}

interface InboxRow {
  id: string;
  store_id: string;
  connection_id: string;
  state: string;
  signature_valid: boolean;
  occurred_at: Date | null;
  received_at: Date;
  payload: unknown;
}

function mergeDetail(ev: OrderSnapshot, d: OrderSnapshot): OrderSnapshot {
  return {
    ...d,
    orderStatus: d.orderStatus ?? ev.orderStatus,
    paymentStatus: d.paymentStatus ?? ev.paymentStatus,
    paidAt: d.paidAt ?? ev.paidAt,
    settledAt: d.settledAt ?? ev.settledAt,
    payRef: d.payRef ?? ev.payRef,
    paymentFee: d.paymentFee ?? ev.paymentFee,
    scalevFee: d.scalevFee ?? ev.scalevFee,
    customer: d.customer && d.customer.externalId === ev.customer?.externalId ? { ...d.customer, phone: d.customer.phone ?? ev.customer.phone } : (d.customer ?? ev.customer),
    attribution: mergeAttribution(d.attribution, ev.attribution),
    payment: ev.payment ?? d.payment,
    refund: ev.refund ?? d.refund,
  };
}

const setState = (q: Queryable, id: string, state: "ignored" | "quarantined", note: string) =>
  q.query("update event_inbox set state = $2, last_error = $3, attempts = attempts + 1 where id = $1 and state not in ('applied')", [id, state, note]);

/**
 * Terapkan satu event inbox. Idempoten: event yang sudah applied/ignored/quarantined dilewati.
 * Galat sementara dilempar ulang (worker memakai backoff); payload cacat dikarantina tanpa retry.
 */
export async function applyInboxEvent(pool: Pool, eventId: string, deps: ApplyDeps = {}): Promise<InboxOutcome> {
  const now = deps.now ?? (() => new Date());
  const ev = await maybeOne<InboxRow>(
    pool,
    "select id::text, store_id::text, connection_id::text, state, signature_valid, occurred_at, received_at, payload from event_inbox where id = $1",
    [eventId],
  );
  if (!ev) throw new Error("Event inbox tidak ditemukan.");
  if (["applied", "ignored", "quarantined"].includes(ev.state) || !ev.signature_valid) return { status: "skipped", revisions: 0, note: null };

  try {
    const env = parseEnvelope(ev.payload);
    const cls = classifyKind(env.kind);
    if (cls !== "order") {
      const note = cls === "ignored_checkout" ? "fitur_checkout_belum_tersedia" : "jenis_event_tidak_mengubah_data";
      await setState(pool, ev.id, "ignored", note);
      return { status: "ignored", revisions: 0, note };
    }
    let snap = normalizeOrderData(env.data, { kind: env.kind, occurredAt: env.occurredAt });
    let eventTime = env.occurredAt ?? ev.received_at;

    // Payload kurang lengkap dan order belum ada: ambil detail dari API baca (di luar transaksi).
    if (!isComplete(snap)) {
      const exists = await maybeOne(pool, "select 1 as x from orders where store_id = $1 and external_id = $2", [ev.store_id, snap.externalId]);
      if (!exists) {
        if (!deps.readClientFor) throw new DetailUnavailableError();
        const detail = await (await deps.readClientFor(ev.connection_id)).getOrder(snap.externalId);
        if (!detail) throw new DetailUnavailableError();
        snap = mergeDetail(snap, detail);
        const seen = detail.updatedAt ?? now();
        if (seen.getTime() > eventTime.getTime()) eventTime = seen;
      }
    }

    // Aman diulang saat deadlock: isi transaksi murni database (inbox, order, job, outbox).
    return await withTxRetry(async (tx) => {
      const lock = await maybeOne<{ state: string }>(tx, "select state from event_inbox where id = $1 for update", [ev.id]);
      if (!lock || ["applied", "ignored", "quarantined"].includes(lock.state)) return { status: "skipped" as const, revisions: 0, note: null };
      const r = await applySnapshot(tx, { storeUuid: ev.store_id, snapshot: snap, eventTime, origin: "webhook", eventId: ev.id });
      if (deps.hooks?.beforeCommit) await deps.hooks.beforeCommit(tx);
      await tx.query("update event_inbox set state = 'applied', applied_at = now(), attempts = attempts + 1, last_error = $2 where id = $1", [ev.id, r.note]);
      return { status: "applied" as const, revisions: r.revisions, note: r.note, paidFirst: r.paidFirst };
    }, pool);
  } catch (e) {
    const msg = safeErrorMessage(e);
    if (e instanceof PayloadInvalidError) {
      await setState(pool, ev.id, "quarantined", msg);
      return { status: "quarantined", revisions: 0, note: msg };
    }
    await pool.query(
      "update event_inbox set state = 'failed', attempts = attempts + 1, last_error = $2 where id = $1 and state not in ('applied', 'ignored', 'quarantined')",
      [ev.id, msg],
    ).catch(() => undefined);
    throw e;
  }
}
