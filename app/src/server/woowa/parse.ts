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
  /** Gema pesan keluar kita atau pesan grup: diabaikan. */
  ignore: boolean;
}

export function parseInbound(raw: unknown): Inbound {
  const list = containers(raw);
  // Nama yang jelas berarti "pengirim" menang di tingkat mana pun; "phone"/"number" bisa jadi nomor perangkat sendiri.
  const senders = ["from", "sender", "chat_id", "chatId", "remoteJid", "phone_no", "phone", "wa_number", "number"].flatMap((k) =>
    list.flatMap((o) => {
      const r = phoneValue.safeParse(o[k]);
      return r.success ? [String(r.data)] : [];
    }),
  );
  const group = senders.some((s) => s.endsWith("@g.us")) || list.some((o) => o.is_group === true || o.isGroup === true);
  const fromMe = list.some((o) => o.from_me === true || o.fromMe === true);
  // Kandidat pertama yang benar-benar nomor: nama, `@lid` dan id buram dilewati, bukan menghentikan pencarian (R-27).
  const phone = senders.map((s) => normalizePhoneId(s.replace(/@(c\.us|s\.whatsapp\.net)$/, ""))).find((p) => p !== null) ?? null;
  // Bukan `id` generik: bisa berupa id percakapan, sehingga pesan berbeda terlihat sama (R-21).
  const msgId = pick(list, MSG_ID, idValue);
  return {
    phone: group ? null : phone,
    text: pick(list, ["message", "text", "body", "msg", "content"], textValue) ?? null,
    msgId: msgId === undefined ? null : String(msgId),
    ignore: group || fromMe,
  };
}

// Kunci pun bisa memuat nomor, nama atau teks: hanya yang berbentuk nama field yang dipertahankan.
const maskKey = (k: string): string => (k.replace(/\D/g, "").length >= 6 ? "«kunci-angka»" : /^[A-Za-z_][\w.-]{0,59}$/.test(k) ? k : "«kunci-lain»");

/** Bentuk payload tanpa isi: kunci dipertahankan, nilai diganti jenis dan panjang. Aman disimpan dan dicetak. */
export function maskShape(v: unknown, depth = 0): unknown {
  if (v === null || typeof v === "boolean") return v;
  if (typeof v === "number") return `«angka:${String(v).length}»`;
  if (typeof v === "string") return `«${/^\+?\d+(@\S+)?$/.test(v) ? "angka" : "teks"}:${v.length}»`;
  if (depth >= 5) return "«dalam»";
  if (Array.isArray(v)) return v.slice(0, 5).map((x) => maskShape(x, depth + 1));
  if (typeof v !== "object") return "«lain»";
  return Object.fromEntries(Object.entries(v as Obj).slice(0, 40).map(([k, x]) => [maskKey(k), maskShape(x, depth + 1)]));
}
