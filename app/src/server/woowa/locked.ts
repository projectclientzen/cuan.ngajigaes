// Adaptor nyata WooWa: ADA tetapi TERKUNCI. Kontrak API WooWa Eco belum divalidasi (STATUS.md: "Belum diuji"), jadi tidak
// ada satu pun permintaan jaringan yang ditulis di sini. Membuka kunci butuh mandat, nomor uji, validasi sesi dan
// persetujuan eksplisit (PRD 11). Sampai itu terjadi, ready() = false sehingga semua pesan ditahan (TRANSPORT_DOWN).
import type { Env } from "@/server/env";
import { WoowaLockedError, type LookupResult, type SendRequest, type SendResult, type WoowaTransport } from "./transport";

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

  async send(_req: SendRequest): Promise<SendResult> {
    throw new WoowaLockedError("Adaptor WooWa nyata terkunci: kontrak API belum divalidasi.");
  }

  async lookup(_key: string): Promise<LookupResult> {
    throw new WoowaLockedError("Adaptor WooWa nyata terkunci: kontrak API belum divalidasi.");
  }
}
