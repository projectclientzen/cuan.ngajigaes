// Pengurai respons dan payload WooWa. Dokumentasi resmi tidak menjelaskan bentuknya (eksekusi/catatan/woowa-kontrak-api.md
// bagian 4), jadi nama field dicari dari daftar kandidat dan apa pun yang tidak jelas dianggap TIDAK dikenal, bukan berhasil.
// Murni, tanpa jaringan: dipakai adaptor, webhook dan `npm run woowa:cek-kontrak`.
import { z } from "zod";
import { normalizePhoneId } from "@/domain/woowa/phone";
import type { EvidenceKind } from "@/domain/woowa/types";

type Obj = Record<string, unknown>;
const asObj = z.record(z.string(), z.unknown());
const idValue = z.union([z.string().trim().min(1).max(120), z.number().int().positive()]);
const phoneValue = z.union([z.string().min(8).max(64), z.number().int().positive()]);
const textValue = z.string().max(4096);

const WRAPPERS = ["data", "result", "results", "response", "payload", "message"] as const;
const MSG_ID = ["msg_id", "msgid", "msgId", "message_id", "messageId"] as const;

/** Akar beserta satu tingkat pembungkus yang lazim. */
function containers(raw: unknown): Obj[] {
  const root = asObj.safeParse(raw);
  if (!root.success) return [];
  const out = [root.data];
  for (const k of WRAPPERS) {
    const v = root.data[k];
    const o = asObj.safeParse(Array.isArray(v) ? v[0] : v);
    if (o.success) out.push(o.data);
  }
  return out;
}

function pick<T>(list: Obj[], keys: readonly string[], schema: z.ZodType<T>): T | undefined {
  for (const o of list)
    for (const k of keys) {
      const r = schema.safeParse(o[k]);
      if (r.success) return r.data;
    }
  return undefined;
}

const saysFailed = (list: Obj[]): boolean =>
  list.some((o) => o.success === false || o.status === false || (typeof o.status === "string" && /^(error|failed|fail|gagal)$/i.test(o.status)) || (o.error !== undefined && o.error !== null && o.error !== false && o.error !== ""));

/** msg_id apa pun yang disebut respons, walau hasilnya tidak bisa dipercaya: hanya untuk menanyakan status. */
export function parseMsgId(raw: unknown): string | null {
  const id = pick(containers(raw), MSG_ID, idValue);
  return id === undefined ? null : String(id);
}

/** msg_id bila respons kirim jelas berhasil; null = tidak dikenal (pesan ditahan, tidak dianggap terkirim). */
export function parseSendResponse(raw: unknown): { msgId: string } | null {
  const list = containers(raw);
  if (saysFailed(list)) return null;
  const id = pick(list, MSG_ID, idValue);
  return id === undefined ? null : { msgId: String(id) };
}

/**
 * Status satu pesan. Hanya bukti positif dengan kata persis; "gagal", "success", "sent" dan "received" sengaja diabaikan
 * karena bisa berarti hasil panggilan API, bukan nasib pesan. Longgarkan hanya setelah ada contoh nyata.
 */
export function parseStatusResponse(raw: unknown): EvidenceKind | null {
  const s = pick(containers(raw), ["msg_status", "message_status", "delivery_status", "status"], z.string())?.trim().toLowerCase();
  if (!s) return null;
  if (s === "read" || s === "dibaca") return "read";
  if (s === "delivered" || s === "sampai") return "delivered";
  return null;
}

/** Baris rekap `report_json` yang punya msg_id dan status yang dikenal. */
export function parseReport(raw: unknown): { msgId: string; kind: EvidenceKind }[] {
  const root = asObj.safeParse(raw);
  const list = Array.isArray(raw) ? raw : root.success ? (["data", "result", "results", "report"].map((k) => root.data[k]).find(Array.isArray) ?? []) : [];
  const out: { msgId: string; kind: EvidenceKind }[] = [];
  for (const item of list as unknown[]) {
    const o = asObj.safeParse(item);
    if (!o.success) continue;
    const id = pick([o.data], MSG_ID, idValue);
    const kind = parseStatusResponse(o.data);
    if (id !== undefined && kind) out.push({ msgId: String(id), kind });
  }
  return out;
}

/** true HANYA bila respons jelas menyatakan nomor tidak terdaftar WhatsApp. */
export function isNotRegistered(raw: unknown): boolean {
  if (typeof raw === "string") return /^\s*(not[ _-]?(registered|exists?)|unregistered|tidak terdaftar)\s*$/i.test(raw);
  return containers(raw).some(
    (o) => o.exists === false || o.registered === false || o.is_registered === false || ["status", "result", "message"].some((k) => typeof o[k] === "string" && isNotRegistered(o[k])),
  );
}

const DISCONNECTED = /^\s*(disconnected|not[ _-]?connected|logged[ _-]?out|terputus|(belum|tidak) (terhubung|tersambung))\s*$/i;

/** true HANYA bila respons `qr_status` jelas menyatakan perangkat terputus. */
export function isDisconnected(raw: unknown): boolean {
  if (typeof raw === "string") return DISCONNECTED.test(raw);
  return containers(raw).some(
    (o) => o.connected === false || o.is_connected === false || ["status", "qr_status", "state", "result", "message"].some((k) => typeof o[k] === "string" && DISCONNECTED.test(o[k])),
  );
}

export interface Inbound {
  /** E.164 pengirim; null bila tidak ditemukan atau tidak valid. */
  phone: string | null;
  text: string | null;
  msgId: string | null;
  /** Gema pesan keluar kita, pesan grup atau callback status: diabaikan. */
  ignore: boolean;
  /** Callback status pesan keluar (`results.ack`). Membawa `results.apiKey`: tidak ada satu pun nilainya yang dibaca. */
  ack?: true;
}

// Nilai `group_flag` dan `direction` belum terbukti (eksekusi/catatan/agen-AY-woowa.md): hanya yang jelas yang dianggap.
const GROUP = /^(1|true|yes|y|group|grup)$/i;
const OUTBOUND = /^(out|outgoing|outbound|outbox|sent|keluar)$/i;
/** Nomor dari satu nilai payload; null bila bukan nomor (nama, `@lid`, id buram). Tanda arah teks bawaan WhatsApp dibuang. */
const phoneOf = (v: unknown): string | null =>
  typeof v === "string" || typeof v === "number" ? normalizePhoneId(String(v).replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "").replace(/@(c\.us|s\.whatsapp\.net)$/, "")) : null;

export function parseInbound(raw: unknown): Inbound {
  const list = containers(raw);
  const root = list[0];
  if (root && typeof root.message !== "string" && asObj.safeParse(asObj.safeParse(root.results).data?.ack).success) return { phone: null, text: null, msgId: null, ignore: true, ack: true };
  // Nama yang jelas berarti "pengirim" menang di tingkat mana pun; "phone"/"number" bisa jadi nomor perangkat sendiri.
  // Bentuk pesan nyata tidak punya field pengirim yang jelas. `contact_name` dipakai paling akhir dan hanya bila isinya memang
  // nomor (kontak belum tersimpan); `sender_name` diisi pengirim sendiri dan `scan_number`/`quote_from` belum jelas artinya.
  const senders = ["from", "sender", "chat_id", "chatId", "remoteJid", "phone_no", "phone", "wa_number", "number", "contact_name"].flatMap((k) =>
    list.flatMap((o) => {
      const r = phoneValue.safeParse(o[k]);
      return r.success ? [String(r.data)] : [];
    }),
  );
  const group = senders.some((s) => s.endsWith("@g.us")) || list.some((o) => o.is_group === true || o.isGroup === true || GROUP.test(String(o.group_flag)));
  const fromMe = list.some((o) => o.from_me === true || o.fromMe === true || OUTBOUND.test(String(o.direction)));
  // Kandidat pertama yang benar-benar nomor: nama, `@lid` dan id buram dilewati, bukan menghentikan pencarian (R-27).
  const own = phoneOf(pick(list, ["my_number"], phoneValue));
  const phone = senders.map(phoneOf).find((p) => p !== null && p !== own) ?? null;
  // Bukan `id` generik: bisa berupa id percakapan, sehingga pesan berbeda terlihat sama (R-21).
  const msgId = pick(list, MSG_ID, idValue);
  return {
    phone: group ? null : phone,
    text: pick(list, ["message", "text", "body", "msg", "content"], textValue) ?? null,
    msgId: msgId === undefined ? null : String(msgId),
    ignore: group || fromMe,
  };
}

// WooWa tidak mendokumentasikan arti angka `ack` (collection.json tidak menyebutnya): BELUM TERBUKTI, dibuktikan di uji 4a.
// Dua konvensi otomasi WhatsApp yang lazim bergeser satu angka (2 = sampai di yang satu, baru diterima server di yang lain),
// jadi tiap angka diambil arti TERENDAH-nya. 0, negatif dan angka lain diabaikan: tidak pernah ada `failed` dari ack.
const ACK_KIND: Record<string, EvidenceKind> = { "1": "accepted", "2": "accepted", "3": "delivered", "4": "read", "5": "read" };

/** ID pesan dan arti callback `results.ack`. Hanya `ack.id`, `ack.serialized` dan `ack.ack` yang dibaca, bukan `apiKey`. */
export function parseAck(raw: unknown): { id: string | null; serialized: string | null; kind: EvidenceKind | null } {
  const ack = asObj.safeParse(asObj.safeParse(asObj.safeParse(raw).data?.results).data?.ack).data;
  const ref = (v: unknown): string | null => {
    const r = idValue.safeParse(v);
    return r.success ? String(r.data) : null;
  };
  return { id: ref(ack?.id), serialized: ref(ack?.serialized), kind: ACK_KIND[String(ack?.ack)] ?? null };
}

// Kunci pun bisa memuat nomor, nama atau teks: hanya yang berbentuk nama field yang dipertahankan.
const maskKey = (k: string): string => (k.replace(/\D/g, "").length >= 6 ? "«kunci-angka»" : /^[A-Za-z_][\w.-]{0,59}$/.test(k) ? k : "«kunci-lain»");

// Nilai pilihan pendek yang boleh tampil apa adanya (tanpa angka panjang atau spasi, jadi bukan nomor atau kalimat).
const ENUM_KEYS = new Set(["type", "direction", "message_type", "group_flag", "ack"]);
const isEnum = (v: unknown): boolean => (typeof v === "string" || typeof v === "number") && /^([A-Za-z_-]{1,20}|\d)$/.test(String(v));

/**
 * Bentuk payload tanpa isi: kunci dipertahankan, nilai diganti jenis dan panjang. Aman disimpan dan dicetak.
 * `«nomor:n»` = nilainya nomor seluler Indonesia; `«nomor-sendiri»` = sama dengan `my_number` di objek yang sama.
 */
export function maskShape(v: unknown, depth = 0): unknown {
  if (v === null || typeof v === "boolean") return v;
  if ((typeof v === "number" || typeof v === "string") && phoneOf(v)) return `«nomor:${String(v).length}»`;
  if (typeof v === "number") return `«angka:${String(v).length}»`;
  if (typeof v === "string") return `«${/^\+?\d+(@\S+)?$/.test(v) ? "angka" : "teks"}:${v.length}»`;
  if (depth >= 5) return "«dalam»";
  if (Array.isArray(v)) return v.slice(0, 5).map((x) => maskShape(x, depth + 1));
  if (typeof v !== "object") return "«lain»";
  const own = phoneOf((v as Obj).my_number);
  return Object.fromEntries(
    Object.entries(v as Obj)
      .slice(0, 40)
      .map(([k, x]) => [maskKey(k), ENUM_KEYS.has(k) && isEnum(x) ? x : own && k !== "my_number" && phoneOf(x) === own ? "«nomor-sendiri»" : maskShape(x, depth + 1)]),
  );
}
