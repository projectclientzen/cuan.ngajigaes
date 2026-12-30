import { getEnv, type Env } from "@/server/env";
import { resolveSecret } from "@/server/secrets";
import { LockedWoowaTransport, woowaSendUnlocked } from "./locked";
import { NotifapiTransport } from "./notifapi";
import { RecordingTransport } from "./recording";
import type { WoowaTransport } from "./transport";

const g = globalThis as { __ngWoowaRecording?: RecordingTransport; __ngWoowaLiveSim?: RecordingTransport };

/** Singleton perekam per proses (demo dan test). */
export function recordingTransport(): RecordingTransport {
  return (g.__ngWoowaRecording ??= new RecordingTransport());
}

export function resetRecordingTransport(): void {
  g.__ngWoowaRecording = undefined;
}

/**
 * Perekam untuk live yang pengirimannya terkunci: hanya menampung pesan simulasi. Ia tidak tahu apa pun tentang pesan nyata,
 * jadi tidak boleh menjawab "tidak ditemukan" (R-67: pesan `unknown` nyata akan antre lagi dan terkirim dua kali), dan tidak
 * menyimpan nomor serta isi di memori (R-77).
 */
function liveSimulator(): RecordingTransport {
  return (g.__ngWoowaLiveSim ??= Object.assign(new RecordingTransport({ authoritativeLookup: false, keepLog: false }), { lookupFails: true }));
}

/**
 * Pemilihan transport. Demo/test SELALU perekam, walau flag keliru (env.ts sudah memaksa flag mati, ini lapisan kedua).
 * Adaptor nyata hanya bila live, kedua flag menyala dan WOOWA_API_KEY ada. Flag menyala tanpa kunci = terkunci (bukan
 * perekam), supaya pesan produksi tidak pernah tercatat "diterima" padahal tidak dikirim.
 */
export function selectTransport(env: Env = getEnv(), source: Record<string, string | undefined> = process.env): WoowaTransport {
  if (env.mode !== "live") return recordingTransport();
  if (!woowaSendUnlocked(env)) return liveSimulator();
  const key = resolveSecret("env:WOOWA_API_KEY", source);
  return key ? new NotifapiTransport({ key, mode: env.mode }) : new LockedWoowaTransport();
}

export { woowaSendUnlocked };
export type { WoowaTransport };
