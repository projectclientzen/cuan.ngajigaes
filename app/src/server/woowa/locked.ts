// Adaptor terkunci: dipakai bila live dan kedua flag menyala tetapi WOOWA_API_KEY belum ada. ready() = false sehingga
// semua pesan ditahan (TRANSPORT_DOWN) tanpa permintaan jaringan.
import type { Env } from "@/server/env";
import { WoowaLockedError, type LookupResult, type SendResult, type WoowaTransport } from "./transport";

/** Gerbang tunggal: hanya live yang menyalakan WOOWA_SEND_ENABLED dan CONNECTORS_ENABLED sekaligus yang lolos. */
export function woowaSendUnlocked(env: Pick<Env, "mode" | "woowaSendEnabled" | "connectorsEnabled">): boolean {
  return env.mode === "live" && env.woowaSendEnabled && env.connectorsEnabled;
}

export class LockedWoowaTransport implements WoowaTransport {
  readonly name = "woowa-locked";
  readonly authoritativeLookup = false;

  ready(): boolean {
    return false;
  }

  async send(): Promise<SendResult> {
    throw new WoowaLockedError("Adaptor WooWa terkunci: WOOWA_API_KEY belum ada.");
  }

  async lookup(): Promise<LookupResult> {
    throw new WoowaLockedError("Adaptor WooWa terkunci: WOOWA_API_KEY belum ada.");
  }
}
