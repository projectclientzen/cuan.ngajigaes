// Adaptor terkunci: dipakai bila live dan kedua flag menyala tetapi WOOWA_API_KEY belum ada. ready() = false sehingga
// semua pesan ditahan (TRANSPORT_DOWN) tanpa permintaan jaringan.
import type { Env } from "@/server/env";
import { WoowaLockedError, type LookupResult, type SendResult, type WoowaTransport } from "./transport";

/** Gerbang tunggal: hanya live yang menyalakan WOOWA_SEND_ENABLED dan CONNECTORS_ENABLED sekaligus yang lolos. */
export function woowaSendUnlocked(env: Pick<Env, "mode" | "woowaSendEnabled" | "connectorsEnabled">): boolean {
  return env.mode === "live" && env.woowaSendEnabled && env.connectorsEnabled;
}

/** Tautan https tanpa spasi atau userinfo pada host di WOOWA_LINK_HOSTS (atau subdomainnya). Daftar kosong = tidak ada yang boleh. */
export function linkAllowed(url: string, source: Record<string, string | undefined> = process.env): boolean {
  // Spasi dan `\` bisa menyisipkan tautan kedua di teks pesan atau dibaca berbeda oleh WhatsApp.
  if (/[\s\\@]/.test(url)) return false;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  const hosts = (source.WOOWA_LINK_HOSTS ?? "").toLowerCase().split(/[\s,]+/).filter(Boolean);
  return u.protocol === "https:" && hosts.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`));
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
