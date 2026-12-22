// Operasi PostgreSQL kecil yang dipakai di luar penyimpanan: antrean pesan dari alur P5 dan pekerjaan pascapembelian
// (dalam transaksi pemanggil, sehingga pesan lahir atomik bersama perpindahan token), blokir tujuan dan pembatalan antrean kontak.
import { maskPhone, normalizePhoneId } from "@/domain/woowa/phone";
import { findWoowaTemplate } from "@/domain/woowa/templates";
import type { OutboundPurpose } from "@/domain/woowa/types";
import { maybeOne, rows, type Queryable } from "@/server/db/tx";
import { decryptValue, phoneDestKey } from "./identity";
import { realSendMode } from "./live-switch";

/** Nomor E.164 dari identitas telepon terverifikasi milik kontak; null bila tidak ada atau tidak valid. */
export async function phoneOfContact(q: Queryable, contactId: string): Promise<string | null> {
  const r = await maybeOne<{ value_enc: string }>(
    q,
    "select value_enc from identities where contact_id = $1 and kind = 'phone' and verified_at is not null order by created_at, id limit 1",
    [contactId],
  );
  const raw = r ? decryptValue(r.value_enc) : null;
  return normalizePhoneId(raw);
}

export async function destKeyOfContact(q: Queryable, contactId: string): Promise<string> {
  const e164 = await phoneOfContact(q, contactId);
  return e164 ? phoneDestKey(e164) : `nophone:${contactId}`;
}

export interface FlowMessageInput {
  storeUuid: string;
  tokenId: string;
  stepKey: string;
  contactId: string;
  dealId: string;
  orderId: string | null;
  intentId: string | null;
  purpose: OutboundPurpose;
  templateKey: string;
  templateVersion: number;
  offerProductId: string | null;
  mode: "simulation" | "production";
  now: Date;
  /** Alur after-sales: tunduk pada jeda balasan pelanggan dan batas frekuensi hanya menunda. */
  afterSales?: boolean;
  /** Pengingat terikat jadwal: lewat dari ini pesan dibatalkan, bukan dikirim terlambat. */
  expiresAt?: Date | null;
}

/** Antrekan pesan dari blok pesan alur. Kunci dedup per token dan langkah: perpindahan yang diulang tidak menggandakan pesan. */
export async function enqueueFlowMessage(tx: Queryable, m: FlowMessageInput): Promise<boolean> {
  const dest = await destKeyOfContact(tx, m.contactId);
  const ctx = { dealId: m.dealId, stepKey: m.stepKey, ...(m.orderId ? { orderId: m.orderId } : {}), ...(m.intentId ? { intentId: m.intentId } : {}), ...(m.offerProductId ? { offerProductId: m.offerProductId } : {}), ...(m.afterSales ? { defer: true, pausable: true } : {}) };
  const r = await maybeOne<{ id: string }>(
    tx,
    `insert into messages (store_id, source, source_ref, contact_id, dest_key, purpose, mode, template_key, template_version, dedup_key, not_before, context, expires_at)
     values ($1, 'flow', $2, $3, $4, $5, $12, $6, $7, $8, $9, $10::jsonb, $11)
     on conflict (store_id, dedup_key) do nothing returning id`,
    [m.storeUuid, m.tokenId, m.contactId, dest, m.purpose, m.templateKey, m.templateVersion, `flow:${m.tokenId}:${m.stepKey}`, m.now, JSON.stringify(ctx), m.expiresAt ?? null, m.mode],
  );
  return r !== null;
}

/**
 * Pesan pascapembelian untuk satu order yang terbukti lunas. Kunci `postpurchase:<orderId>` membuatnya sekali walau pekerjaan
 * dijalankan ulang. Tanpa kontak atau nomor, pesan tetap dibuat lalu diblokir pengendali (NO_DESTINATION) agar terlihat di hasil.
 */
export async function enqueuePostpurchase(tx: Queryable, storeUuid: string, orderId: string, now: Date): Promise<"queued" | "duplicate" | "skipped"> {
  const o = await maybeOne<{ contact_id: string | null }>(tx, "select contact_id from orders where id = $1 and store_id = $2", [orderId, storeUuid]);
  if (!o?.contact_id) return "skipped";
  const tpl = findWoowaTemplate("pascabeli_terima_kasih", 1)!;
  const dest = await destKeyOfContact(tx, o.contact_id);
  const mode = await realSendMode(tx, storeUuid, "postpurchase");
  const r = await maybeOne<{ id: string }>(
    tx,
    `insert into messages (store_id, source, source_ref, contact_id, dest_key, purpose, mode, template_key, template_version, dedup_key, not_before, context)
     values ($1, 'postpurchase', $2, $3, $4, 'post_purchase', $10, $5, $6, $7, $8, $9::jsonb)
     on conflict (store_id, dedup_key) do nothing returning id`,
    [storeUuid, orderId, o.contact_id, dest, tpl.key, tpl.version, `postpurchase:${orderId}`, now, JSON.stringify({ orderId }), mode],
  );
  return r ? "queued" : "duplicate";
}

/** Batalkan pesan queued milik satu kontak (STOP atau opt-out oleh CS). Mengembalikan jumlah. */
export async function cancelContactMessages(tx: Queryable, storeUuid: string, contactId: string, code: string, now: Date): Promise<number> {
  const r = await tx.query(
    `update messages set status = 'blocked', block_code = $3, hold_code = null, updated_at = $4
      where store_id = $1 and contact_id = $2 and status = 'queued'`,
    [storeUuid, contactId, code, now],
  );
  return r.rowCount ?? 0;
}

/** Blokir tujuan kontak lintas profil dan batalkan antrean ke nomor itu. Dipanggil dari opt-out CS dalam transaksinya. */
export async function blockContactDestinations(tx: Queryable, storeUuid: string, contactId: string, source: string, evidence: string, now: Date): Promise<{ blocked: number; cancelled: number }> {
  const ids = await rows<{ value_enc: string }>(tx, "select value_enc from identities where contact_id = $1 and kind = 'phone'", [contactId]);
  let blocked = 0;
  let cancelled = 0;
  for (const i of ids) {
    const e164 = normalizePhoneId(decryptValue(i.value_enc));
    if (!e164) continue;
    const key = phoneDestKey(e164);
    const b = await tx.query("insert into message_blocks (store_id, dest_key, source, evidence, blocked_at) values ($1, $2, $3, $4, $5) on conflict (store_id, dest_key) do nothing", [storeUuid, key, source, evidence, now]);
    blocked += b.rowCount ?? 0;
    const c = await tx.query("update messages set status = 'blocked', block_code = 'OPT_OUT', hold_code = null, updated_at = $3 where store_id = $1 and dest_key = $2 and status = 'queued'", [storeUuid, key, now]);
    cancelled += c.rowCount ?? 0;
  }
  cancelled += await cancelContactMessages(tx, storeUuid, contactId, "OPT_OUT", now);
  return { blocked, cancelled };
}

/** Hapus data pelanggan: nomornya dibuang dari daftar uji internal, dan ID pesan uji ke nomor berbentuk sama dikosongkan. */
export async function forgetTestNumbers(tx: Queryable, storeUuid: string, contactId: string): Promise<void> {
  const ids = await rows<{ value_enc: string }>(tx, "select value_enc from identities where contact_id = $1 and kind = 'phone'", [contactId]);
  const own = new Set(ids.map((i) => normalizePhoneId(decryptValue(i.value_enc))).filter((n): n is string => n !== null));
  if (own.size === 0) return;
  // Daftar uji per broadcast (R-39). Pemicu 1091 hanya mengizinkan pengurangan pada broadcast yang sudah dijadwalkan.
  for (const b of await rows<{ id: string; internal_numbers: string[] }>(tx, "select id, internal_numbers from broadcasts where store_id = $1 and internal_numbers <> '{}' for update", [storeUuid])) {
    const left = b.internal_numbers.filter((v) => !own.has(decryptValue(v) ?? ""));
    if (left.length < b.internal_numbers.length) await tx.query("update broadcasts set internal_numbers = $2::text[] where id = $1", [b.id, left]);
  }
  await tx.query("update woowa_flow_tests set provider_ref = null where store_id = $1 and dest_masked = any($2::text[])", [storeUuid, [...own].map((n) => maskPhone(n))]);
  const p = await maybeOne<{ config: { internalNumbers?: string[] } }>(tx, "select config from woowa_policy where store_id = $1 for update", [storeUuid]);
  const list = p?.config.internalNumbers ?? [];
  const kept = list.filter((v) => !own.has(decryptValue(v) ?? ""));
  if (kept.length < list.length) await tx.query("update woowa_policy set config = jsonb_set(config, '{internalNumbers}', $2::jsonb) where store_id = $1", [storeUuid, JSON.stringify(kept)]);
}
