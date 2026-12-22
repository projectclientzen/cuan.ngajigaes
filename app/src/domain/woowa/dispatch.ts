// Keputusan kirim: satu fungsi murni yang dipakai setiap pesan (broadcast, alur P5, pascapembelian) tepat sebelum
// permintaan keluar (PRD 12 "Pemeriksaan terakhir sebelum kirim"). Urutan memberi arti prioritas:
// blokir dan izin, lalu status transaksi, tautan, versi, batas waktu, mode, frekuensi, lalu penahanan (jeda, jam, kuota).
import { WIB_OFFSET_MS } from "@/domain/pipeline/engine";
import { isMarketing, type BroadcastMode, type OutboundPurpose } from "./types";

export interface SendLimits {
  windowStartHour: number;
  windowEndHour: number;
  /** Maksimal pesan otomatis (alur dan pascapembelian) per nomor dalam 24 jam. */
  maxAutoPer24h: number;
  /** Maksimal promosi per nomor dalam 7 hari. */
  maxPromoPer7d: number;
  /** Kuota kirim harian satu pengirim (hari WIB). */
  dailyQuota: number;
  /** Percobaan ulang untuk penolakan sementara yang pasti belum terkirim. */
  retryDelaysMin: readonly number[];
  /** Jeda pemeriksaan ulang untuk status belum pasti, dan batas penahanan. */
  recheckMinutes: number;
  maxHolds: number;
}

/** Usulan PRD 11; seluruhnya parameter uji yang dapat diubah. */
export const DEFAULT_LIMITS: SendLimits = {
  windowStartHour: 9,
  windowEndHour: 18,
  maxAutoPer24h: 1,
  maxPromoPer7d: 2,
  dailyQuota: 250,
  retryDelaysMin: [5, 15, 45],
  recheckMinutes: 15,
  maxHolds: 8,
};

/** Batas mutlak (B7): tidak ada kirim 21.00-08.00 WIB, apa pun pengaturannya. */
export const QUIET = { startHour: 8, endHour: 21 } as const;

/** Jenis pesan untuk jam kirim (B7). Broadcast selalu promosi; layanan = pesan alur informasi dan pascapembelian. */
export type MessageKind = "promosi" | "layanan";
export const SERVICE_PURPOSES: readonly OutboundPurpose[] = ["info", "post_purchase"];
export const kindOf = (source: MessageMeta["source"], purpose: OutboundPurpose): MessageKind =>
  source !== "broadcast" && SERVICE_PURPOSES.includes(purpose) ? "layanan" : "promosi";
/** Template yang dihitung sebagai "pengingat acara" untuk batas per acara. */
export const REMINDER_TEMPLATE = "webinar_pengingat";

/** Pengaturan pemilik untuk pesan layanan. Bawaan = aturan yang sama dengan promosi (PRD 11). */
export interface ServiceRules {
  endHour: 18 | 21;
  /** Pesan layanan tidak dihitung dan tidak dibatasi aturan 1 pesan otomatis per 24 jam. */
  skipDailyLimit: boolean;
  /** Maksimal pengingat per acara per peserta; null = tanpa batas tambahan. */
  maxRemindersPerEvent: number | null;
}
export const DEFAULT_SERVICE: ServiceRules = { endHour: 18, skipDailyLimit: false, maxRemindersPerEvent: null };

export interface MessageMeta {
  source: "broadcast" | "flow" | "postpurchase" | "peta";
  /** Peta Produk dan after-sales: batas frekuensi menunda pesan, tidak membuangnya. Masa berlaku tetap berjalan. */
  defer?: boolean;
  purpose: OutboundPurpose;
  mode: BroadcastMode;
  attempts: number;
  holds: number;
  expiresAt: Date | null;
}

export type OrderFact = "paid" | "unpaid" | "closed" | "unknown" | "na";

export interface SendFacts {
  now: Date;
  /** Env: pengiriman produksi hanya bila WOOWA_SEND_ENABLED di live. Selalu false di demo/test. */
  sendEnabled: boolean;
  senderHalted: boolean;
  transportReady: boolean;
  /** Transport benar-benar mengirim (adaptor nyata). */
  realTransport?: boolean;
  /** Broadcast atau alur sumber dijeda. */
  paused: boolean;
  cancelled: boolean;
  destinationBlocked: boolean;
  consent: "granted" | "revoked" | "none" | "unknown";
  payment: OrderFact;
  /** Untuk pemulihan checkout. */
  intent: "abandoned" | "other" | "unknown" | "na";
  owns: boolean | "unknown" | "na";
  link: "ok" | "missing" | "expired" | "na";
  /** Versi yang disetujui sama dengan versi terkini (broadcast). Alur P5 mengunci versi sehingga selalu true. */
  versionOk: boolean;
  templateApproved: boolean;
  /** Mode uji internal: nomor termasuk daftar yang disetujui. */
  internalAllowed: boolean | "na";
  sentAuto24h: number;
  sentPromo7d: number;
  sentToday: number;
  /** Pengaturan layanan toko; kosong = bawaan. */
  service?: ServiceRules;
  /** Pengingat acara yang sudah keluar untuk peserta yang sama. */
  eventReminders?: number;
}

export type Decision =
  | { action: "send" }
  | { action: "hold"; code: string; until: Date | null }
  | { action: "cancel"; code: string };

const MIN = 60_000;
const hourWib = (d: Date): number => new Date(d.getTime() + WIB_OFFSET_MS).getUTCHours();

/** Pukul HH:00 WIB berikutnya yang lebih besar dari `from`. */
export function nextWindowStart(from: Date, startHour: number): Date {
  const w = new Date(from.getTime() + WIB_OFFSET_MS);
  const cand = Date.UTC(w.getUTCFullYear(), w.getUTCMonth(), w.getUTCDate(), startHour) - WIB_OFFSET_MS;
  return new Date(cand > from.getTime() ? cand : cand + 86_400_000);
}

/** Awal hari WIB (00.00) untuk menghitung kuota harian. */
export function wibDayStart(d: Date): Date {
  const w = new Date(d.getTime() + WIB_OFFSET_MS);
  return new Date(Date.UTC(w.getUTCFullYear(), w.getUTCMonth(), w.getUTCDate()) - WIB_OFFSET_MS);
}

export function decideSend(m: MessageMeta, f: SendFacts, limits: SendLimits = DEFAULT_LIMITS): Decision {
  const hold = (code: string, until: Date | null = null): Decision => ({ action: "hold", code, until });
  const cancel = (code: string): Decision => ({ action: "cancel", code });
  const recheck = (code: string): Decision => {
    if (m.holds + 1 >= limits.maxHolds) return cancel("UNCERTAIN_EXHAUSTED");
    return hold(code, new Date(f.now.getTime() + limits.recheckMinutes * MIN));
  };

  // 1. Blokir dan izin mengalahkan semuanya.
  if (f.destinationBlocked) return cancel("OPT_OUT");
  if (f.consent === "unknown") return recheck("UNKNOWN_STATUS");
  if (f.consent === "revoked") return cancel("OPT_OUT");
  if (isMarketing(m.purpose) && f.consent !== "granted") return cancel("NO_CONSENT");
  if (f.cancelled) return cancel("BROADCAST_CANCELLED");

  // 2. Batas waktu absolut. Masa berlaku tidak ikut bergeser walau jadwal bergeser.
  if (m.expiresAt && f.now.getTime() > m.expiresAt.getTime()) return cancel("EXPIRED");

  // 3. Status transaksi. Tidak terverifikasi = tahan, bukan kirim.
  if (m.purpose === "payment_reminder") {
    if (f.payment === "paid") return cancel("PAID");
    if (f.payment === "closed") return cancel("ORDER_CLOSED");
    if (f.payment === "unknown" || f.payment === "na") return recheck("PAYMENT_UNVERIFIED");
  } else if (m.purpose === "post_purchase") {
    if (f.payment === "unknown" || f.payment === "na") return recheck("PAYMENT_UNVERIFIED");
    if (f.payment !== "paid") return cancel("ORDER_CLOSED");
  } else if (m.purpose === "checkout_recovery") {
    if (f.intent === "unknown") return recheck("UNKNOWN_STATUS");
    if (f.intent === "other") return cancel("RECOVERED");
  } else if (m.purpose === "upsell" || m.purpose === "cross_sell" || m.purpose === "promo") {
    if (f.owns === "unknown") return recheck("UNKNOWN_STATUS");
    if (f.owns === true) return cancel("ALREADY_OWNED");
  }

  // 4. Tautan wajib, versi dan template.
  if (f.link === "missing" || f.link === "expired") return cancel("LINK_INVALID");
  if (!f.versionOk) return cancel("VERSION_CHANGED");
  if (!f.templateApproved) return cancel("TEMPLATE_RETIRED");

  // 5. Mode: uji internal hanya ke daftar yang disetujui, produksi hanya bila pengiriman dinyalakan.
  if (m.mode === "internal_test" && f.internalAllowed !== true) return cancel("NOT_ALLOWED_TEST");
  if (m.mode === "production" && !f.sendEnabled) return hold("SEND_DISABLED");
  // Pesan "simulasi" (termasuk semua pesan alur saat ini) tidak pernah dikirim sungguhan.
  if (m.mode === "simulation" && f.realTransport) return hold("SIMULATION_ONLY", new Date(f.now.getTime() + 24 * 60 * MIN));

  // 6. Batas frekuensi per nomor, lintas pengirim dan lintas kampanye.
  const service = kindOf(m.source, m.purpose) === "layanan" ? (f.service ?? DEFAULT_SERVICE) : null;
  if (service && service.maxRemindersPerEvent !== null && (f.eventReminders ?? 0) >= service.maxRemindersPerEvent) return cancel("EVENT_REMINDER_LIMIT");
  const overAuto = m.source !== "broadcast" && !service?.skipDailyLimit && f.sentAuto24h >= limits.maxAutoPer24h;
  if (overAuto || (isMarketing(m.purpose) && f.sentPromo7d >= limits.maxPromoPer7d)) {
    return m.defer ? hold("FREQUENCY_LIMIT", new Date(f.now.getTime() + 60 * MIN)) : cancel("FREQUENCY_LIMIT");
  }

  // 7. Penahanan: henti darurat, jeda, sesi pengirim, jam kirim dan kuota.
  if (f.senderHalted) return hold("EMERGENCY_STOP");
  if (f.paused) return hold("PAUSED");
  if (!f.transportReady) return hold("TRANSPORT_DOWN", new Date(f.now.getTime() + 5 * MIN));
  const h = hourWib(f.now);
  const start = Math.max(limits.windowStartHour, QUIET.startHour);
  const end = Math.min(Math.max(limits.windowEndHour, service?.endHour ?? 0), QUIET.endHour);
  if (h < start || h >= end) return hold("OUTSIDE_WINDOW", nextWindowStart(f.now, start));
  if (f.sentToday >= limits.dailyQuota) return hold("DAILY_QUOTA", nextWindowStart(f.now, limits.windowStartHour));

  return { action: "send" };
}

/** Jeda sebelum percobaan ulang ke-n (n mulai 1). null = percobaan habis. */
export function retryDelayMinutes(attemptsSoFar: number, limits: SendLimits = DEFAULT_LIMITS): number | null {
  return limits.retryDelaysMin[attemptsSoFar - 1] ?? null;
}
