import { getEnv, type Env } from "@/server/env";
import { LockedWoowaTransport, woowaSendUnlocked } from "./locked";
import { RecordingTransport } from "./recording";
import type { WoowaTransport } from "./transport";

const g = globalThis as { __ngWoowaRecording?: RecordingTransport };

/** Singleton perekam per proses (demo dan test). */
export function recordingTransport(): RecordingTransport {
  return (g.__ngWoowaRecording ??= new RecordingTransport());
}

export function resetRecordingTransport(): void {
  g.__ngWoowaRecording = undefined;
}

/**
 * Pemilihan transport. Demo/test SELALU perekam, walau flag keliru (env.ts sudah memaksa flag mati, ini lapisan kedua).
 * Live dengan kedua flag menyala memperoleh adaptor nyata yang terkunci; selain itu tetap perekam.
 */
export function selectTransport(env: Env = getEnv()): WoowaTransport {
  if (env.mode !== "live") return recordingTransport();
  if (woowaSendUnlocked(env)) return new LockedWoowaTransport();
  return recordingTransport();
}

export { woowaSendUnlocked };
export type { WoowaTransport };
