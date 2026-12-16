import type { BroadcastMode, BroadcastStatus, MessageStatus } from "@/types/woowa";

type Tone = "green" | "amber" | "gray" | "red" | "blue";

export const broadcastTone = (s: BroadcastStatus): Tone =>
  s === "completed" || s === "running" ? "green" : s === "scheduled" || s === "approved" ? "blue" : s === "paused" ? "amber" : s === "cancelled" ? "red" : "gray";

export const messageTone = (s: MessageStatus): Tone =>
  s === "delivered" || s === "read" || s === "replied" ? "green" : s === "accepted" ? "blue" : s === "queued" || s === "sending" || s === "unknown" ? "amber" : s === "blocked" || s === "failed" ? "red" : "gray";

export const modeTone = (m: BroadcastMode): Tone => (m === "production" ? "red" : m === "internal_test" ? "amber" : "gray");

/** Label status pesan; "queued" dengan alasan tahan tampil sebagai Ditahan. */
export const MESSAGE_LABEL: Record<MessageStatus, string> = {
  queued: "Masuk antrean",
  sending: "Sedang dikirim",
  accepted: "Diterima penyedia",
  unknown: "Belum diketahui",
  delivered: "Sampai",
  read: "Dibaca",
  replied: "Dibalas",
  blocked: "Diblokir",
  failed: "Gagal",
  cancelled: "Dibatalkan",
};

export const REASON_ORDER = ["duplicate", "no_consent", "opt_out", "already_owned", "frequency_limit", "invalid_contact", "irrelevant"] as const;

/** Waktu WIB tanpa detik untuk input datetime-local. */
export const toWibInput = (iso: string | null): string => (iso ? new Date(Date.parse(iso) + 7 * 3_600_000).toISOString().slice(0, 16) : "");
export const fromWibInput = (v: string): string | null => (v ? `${v}:00+07:00` : null);
