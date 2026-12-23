// Kontrak pembaruan langsung (SSE) bersama server dan klien. Tanpa impor server agar aman dipakai di browser.
// Bentuk pesan: eksekusi/P2-DESAIN.md 6.4. Pesan tidak memuat PII; nomor order tidak dikirim.
import type { Permission } from "./permissions";

/** Jenis data pada change_outbox.entity_kind (migrasi 0007). */
export const LIVE_KINDS = ["order", "payment", "refund", "intent", "contact", "target", "decision", "source", "ad", "product", "pipeline", "product_map", "resync"] as const;
export type LiveKind = (typeof LIVE_KINDS)[number];

export const LIVE_PATH = "/api/v1/events";
export const HEARTBEAT_MS = 15_000;
export const RETRY_MS = 3_000;
/** Sesi dan izin diperiksa ulang selama aliran terbuka. */
export const RECHECK_MS = 5 * 60_000;
/** Polling saat aliran tertunda atau terputus. */
export const POLL_MS = 30_000;
/** Jumlah heartbeat terlewat sebelum status Tertunda. */
export const MISSED_HEARTBEATS = 2;

export interface HelloData {
  store_id: string;
  revision: number;
  heartbeat_ms: number;
  server_time: string;
}
export interface ChangeData {
  store_id: string;
  /** Revisi pertama dalam paket (inklusif). Revisi yang disaring peran tetap dihitung agar urutan terlihat utuh. */
  from_revision: number;
  revision: number;
  kinds: LiveKind[];
  at: string;
}
export interface HeartbeatData {
  revision: number;
  server_time: string;
}
export type ResyncReason = "gap" | "retention" | "forbidden_scope";
export interface ResyncData {
  store_id: string;
  reason: ResyncReason;
  revision: number;
}

/**
 * Izin yang membolehkan melihat jenis perubahan (salah satu cukup). Pesan hanya memberi tahu "ada yang berubah",
 * tetapi jenis yang tidak relevan bagi peran disaring agar tidak membocorkan aktivitas.
 */
const KIND_PERMISSIONS: Record<LiveKind, readonly Permission[]> = {
  order: ["orders.read", "overview.read"],
  payment: ["orders.read", "overview.read", "finance.read"],
  refund: ["orders.read", "finance.read", "overview.read"],
  intent: ["orders.read"],
  contact: ["orders.contact.read", "orders.contact.masked"],
  target: ["targets.read", "overview.read"],
  decision: ["ads.read"],
  source: ["overview.read"],
  ad: ["ads.read"],
  product: ["orders.read"],
  pipeline: ["orders.read"],
  product_map: ["maps.summary"],
  resync: ["overview.read"],
};

/** `permissions` = izin efektif sesi (sudah memperhitungkan pembatasan cakupan), bukan hanya peran. */
export function kindVisibleTo(permissions: readonly Permission[], kind: LiveKind): boolean {
  return KIND_PERMISSIONS[kind].some((p) => permissions.includes(p));
}

export function isLiveKind(v: unknown): v is LiveKind {
  return typeof v === "string" && (LIVE_KINDS as readonly string[]).includes(v);
}

/** Satu bingkai SSE. `data` diserialisasi JSON satu baris; id/retry opsional. */
export function sseFrame(f: { event?: string; id?: number | string | null; retry?: number; data?: unknown }): string {
  let out = "";
  if (f.retry !== undefined) out += `retry: ${f.retry}\n`;
  if (f.id !== undefined && f.id !== null) out += `id: ${f.id}\n`;
  if (f.event) out += `event: ${f.event}\n`;
  if (f.data !== undefined) out += `data: ${JSON.stringify(f.data)}\n`;
  return out + "\n";
}

/** Penguraian satu aliran teks SSE (dipakai tes dan klien uji). Mengembalikan bingkai lengkap dan sisa teks. */
export interface ParsedFrame {
  event: string;
  id: string | null;
  data: string;
  retry: number | null;
}
export function parseSse(buffer: string): { frames: ParsedFrame[]; rest: string } {
  const frames: ParsedFrame[] = [];
  const parts = buffer.split("\n\n");
  const rest = parts.pop() ?? "";
  for (const part of parts) {
    if (!part.trim()) continue;
    const f: ParsedFrame = { event: "message", id: null, data: "", retry: null };
    for (const line of part.split("\n")) {
      if (line.startsWith(":")) continue;
      const i = line.indexOf(":");
      const k = i < 0 ? line : line.slice(0, i);
      const v = i < 0 ? "" : line.slice(i + 1).replace(/^ /, "");
      if (k === "event") f.event = v;
      else if (k === "id") f.id = v;
      else if (k === "data") f.data += (f.data ? "\n" : "") + v;
      else if (k === "retry") f.retry = Number(v);
    }
    frames.push(f);
  }
  return { frames, rest };
}

/**
 * Revisi terakhir yang sudah dilihat klien: header Last-Event-ID (dikirim peramban saat tersambung kembali)
 * atau `?after=` (sambungan ulang manual). Header menang. null = sambungan baru. "invalid" = bukan bilangan bulat tak negatif.
 */
export function parseAfter(header: string | null, query: string | null): number | null | "invalid" {
  const raw = header !== null && header.trim() !== "" ? header : query;
  if (raw === null || raw.trim() === "") return null;
  if (!/^\d{1,15}$/.test(raw.trim())) return "invalid";
  return Number(raw.trim());
}

/** Penanda permintaan otomatis (muat ulang akibat event, polling cadangan): server tidak memperpanjang sesi (R-45). */
export const HEADER_LATAR = "x-ng-latar";
