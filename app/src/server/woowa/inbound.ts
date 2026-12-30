// Penerimaan webhook pesan masuk WooWa (inti, tanpa Next). WooWa tidak menandatangani webhook, jadi satu-satunya bukti asal
// adalah token acak di path; karena itu event hanya boleh melakukan dua hal yang aman: mencatat balasan (pemicu
// `message.replied`) dan menghentikan kiriman (STOP). Kontak tidak pernah dibuat dari webhook. Isi pesan tidak disimpan.
import { createHash, timingSafeEqual } from "node:crypto";
import type { Pool } from "pg";
import { isStopKeyword, normalizePhoneId } from "@/domain/woowa/phone";
import { crmNow } from "@/server/crm/common";
import { getEnv, weakSecretReason } from "@/server/env";
import { recordReply } from "@/server/crm/product-map";
import { maybeOne, rows, withTx } from "@/server/db/tx";
import { decryptValue } from "./identity";
import { woowaSendUnlocked } from "./locked";
import { autoStop, syncBroadcast } from "./controller";
import { maskShape, parseAck, parseInbound } from "./parse";
import { PgWoowaStore } from "./pg";

export const MAX_INBOUND_BYTES = 64 * 1024;
export const MIN_TOKEN_LENGTH = 32;
const PER_MINUTE = 120;

const digest = (s: string) => createHash("sha256").update(s).digest();

/** Token pendek (dan di live, lemah) dianggap tidak ada. */
function usableTokens(env: Record<string, string | undefined>): string[] {
  return [env.WOOWA_WEBHOOK_TOKEN, env.WOOWA_WEBHOOK_TOKEN_PREVIOUS]
    .map((v) => v?.trim() ?? "")
    .filter((w) => w.length >= MIN_TOKEN_LENGTH && !(env.APP_MODE === "live" && weakSecretReason(w)));
}

/** true bila webhook masuk menerima sesuatu. */
export const inboundOpen = (env: Record<string, string | undefined> = process.env): boolean => usableTokens(env).length > 0;

/** Token aktif atau sebelumnya (rotasi). Perbandingan waktu-konstan; token pendek (dan di live, lemah) tidak pernah diterima. */
export function tokenMatches(got: string, env: Record<string, string | undefined> = process.env): boolean {
  let ok = false;
  for (const w of usableTokens(env)) {
    if (timingSafeEqual(digest(got), digest(w))) ok = true;
  }
  return ok;
}

// shortcut: hitungan per proses di memori (nginx juga membatasi /api/webhooks/); pindahkan ke DB bila web jadi >1 proses.
const hits = new Map<string, { minute: number; n: number }>();
export function rateLimited(client: string, now = Date.now()): boolean {
  const minute = Math.floor(now / 60_000);
  const h = hits.get(client);
  if (!h || h.minute !== minute) {
    if (hits.size > 5000) hits.clear();
    hits.set(client, { minute, n: 1 });
    return false;
  }
  return ++h.n > PER_MINUTE;
}

export type InboundOutcome = "stop" | "reply" | "unknown_number" | "ignored" | "ack" | "unrecognized";
export interface InboundResult {
  status: number;
  body: { status: string };
}

// shortcut: dekripsi semua identitas telepon toko (pola yang sama dengan STOP); pakai indeks HMAC bila kontak > puluhan ribu.
async function contactsByPhone(pool: Pool, storeId: string, e164: string): Promise<string[]> {
  const ids = await rows<{ contact_id: string; value_enc: string }>(
    pool,
    "select i.contact_id, i.value_enc from identities i join contacts c on c.id = i.contact_id where c.store_id = $1 and i.kind = 'phone'",
    [storeId],
  );
  return [...new Set(ids.filter((i) => normalizePhoneId(decryptValue(i.value_enc)) === e164).map((i) => i.contact_id))];
}

/**
 * Hubungkan callback status ke pesan keluar milik toko pemilik nomor (WOOWA_WEBHOOK_STORE). Webhook tidak bertanda tangan:
 * yang bisa dilakukan hanya menaikkan status pesan yang ID-nya persis sama. ID yang tidak dikenal tidak disimpan.
 * Kembalian masuk ke bentuk tersimpan agar uji 4a bisa membuktikan field mana yang cocok dengan msg_id respons kirim.
 */
async function applyAck(pool: Pool, payload: unknown, storeCode: string | undefined): Promise<string> {
  const a = parseAck(payload);
  // shortcut: ack yang mendahului penyimpanan msg_id (balapan) tidak diulang; ack berikutnya atau status_msg_id menyusul.
  const refs = [a.id, a.serialized].filter((r): r is string => r !== null && !r.startsWith("rec-"));
  const store = storeCode && (await maybeOne<{ id: string }>(pool, "select id from stores where status = 'active' and code = $1", [storeCode]));
  if (!store || !refs.length) return "tidak";
  const field = (ref: string) => (ref === a.id ? "id" : "serialized");
  const m = await maybeOne<{ provider_ref: string; broadcast_id: string | null }>(pool, "select provider_ref, broadcast_id from messages where store_id = $1 and provider_ref = any($2::text[]) limit 1", [store.id, refs]);
  if (!m) {
    const t = await maybeOne<{ provider_ref: string }>(pool, "select provider_ref from woowa_flow_tests where store_id = $1 and provider_ref = any($2::text[]) limit 1", [store.id, refs]);
    return t ? `uji:${field(t.provider_ref)}` : "tidak";
  }
  if (a.kind) {
    const now = await crmNow(store.id, pool);
    const s = new PgWoowaStore(pool, store.id, () => now);
    await s.recordProviderEvent({ eventKey: `ack:${m.provider_ref}:${a.kind}`, kind: a.kind, providerRef: m.provider_ref, occurredAt: now }, now);
    await syncBroadcast(s, m.broadcast_id);
  }
  return `pesan:${field(m.provider_ref)}`;
}

const BLIND_STOP_REASON = "Otomatis: ada balasan STOP tanpa nomor pengirim. Cari di WhatsApp, catat opt-out kontaknya, lalu Buka kembali.";

export async function receiveWoowaWebhook(
  pool: Pool,
  rawBody: Buffer,
  env: Record<string, string | undefined> = process.env,
  sendUnlocked: () => boolean = () => woowaSendUnlocked(getEnv()),
): Promise<InboundResult> {
  let payload: unknown;
  try {
    payload = JSON.parse(rawBody.toString("utf8"));
  } catch {
    return { status: 400, body: { status: "bukan_json" } };
  }
  const m = parseInbound(payload);
  // Teks ikut kunci: bila msgId ternyata tidak unik per pesan, pesan berbeda tetap berbeda. Tanggal membatasi dampaknya pada
  // balasan yang sama persis di hari lain.
  const basis = m.msgId ? `${m.phone}\n${m.msgId}\n${m.text}` : rawBody.toString("utf8");
  const key = `${digest(basis).toString("hex").slice(0, 40)}:${new Date().toISOString().slice(0, 10)}`;
  const stopText = !m.ignore && isStopKeyword(m.text);
  const stop = stopText && m.phone !== null;
  // STOP tidak pernah dilewati oleh cek ulangan: penghentiannya sudah idempoten sendiri (kunci bukti per toko).
  if (!stop && (await maybeOne(pool, "select 1 as x from woowa_inbound where event_key = $1", [key]))) return { status: 200, body: { status: "duplikat" } };

  // Pemrosesan di bawah idempoten (kunci unik per toko), jadi event baru dicatat SETELAH berhasil: gagal = penyedia boleh mengulang.
  let outcome: InboundOutcome = m.ack ? "ack" : m.ignore ? "ignored" : m.phone ? "unknown_number" : "unrecognized";
  // R-70: nomor pengirim tidak terbaca (mis. kontak tersimpan di ponsel), jadi tidak bisa diblokir. Selama kirim nyata
  // terbuka, semua pengiriman dihentikan sampai pemilik mencatat opt-out itu.
  if (stopText && !m.phone && sendUnlocked()) {
    for (const s of await rows<{ id: string }>(pool, "select id from stores where status = 'active'")) {
      const now = await crmNow(s.id, pool);
      await autoStop(new PgWoowaStore(pool, s.id, () => now), BLIND_STOP_REASON, now);
    }
  }
  const matched = m.ack ? await applyAck(pool, payload, env.WOOWA_WEBHOOK_STORE?.trim()) : null;
  if (!m.ignore && m.phone) {
    // Satu token = satu toko (R-24): balasan hanya dicatat di toko itu. STOP tetap berlaku di semua toko.
    const bound = env.WOOWA_WEBHOOK_STORE?.trim();
    if (!stop && !bound) {
      outcome = "ignored";
      console.warn("[woowa] balasan diabaikan: WOOWA_WEBHOOK_STORE belum diisi kode toko");
    }
    for (const s of await rows<{ id: string; code: string }>(pool, "select id, code from stores where status = 'active' order by code")) {
      if (!stop && s.code !== bound) continue;
      const now = await crmNow(s.id, pool);
      if (stop) {
        // Nomor tak dikenal pun diblokir: bila kelak diimpor, ia sudah berhenti.
        await new PgWoowaStore(pool, s.id, () => now).stopDestination(m.phone, "stop_reply_webhook_tanpa_tanda_tangan", `inbound:woowa:${key}`, now, null);
        outcome = "stop";
        continue;
      }
      for (const contactId of await contactsByPhone(pool, s.id, m.phone)) {
        await withTx((tx) => recordReply(tx, s.id, contactId, `woowa:${key}:${contactId.slice(0, 8)}`, now), pool);
        outcome = "reply";
      }
    }
  }
  await pool.query("insert into woowa_inbound (event_key, outcome, shape) values ($1, $2, $3::jsonb) on conflict do nothing", [key, outcome, JSON.stringify(matched ? { ...(maskShape(payload) as object), _cocok: matched } : maskShape(payload))]);
  return { status: 200, body: { status: "diterima" } };
}
