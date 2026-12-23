// Kanal Telegram (Bot API sendMessage). Satu-satunya berkas alarm yang memakai jaringan; dipilih hanya lewat gerbang di
// notifier.ts (live + ALERTS_ENABLED + CONNECTORS_ENABLED). Token dan chat ID dibaca dari secret_ref saat dipakai dan tidak
// pernah masuk log, riwayat atau respons: semua galat memakai pesan buatan sendiri (URL Bot API memuat token).
import { alertText, type AlertAction, type AlertConfig } from "@/domain/alerts";
import { resolveSecret } from "@/server/secrets";
import type { AlertNotifier } from "./notifier";

const TIMEOUT_MS = 10_000;
// Bentuk ketat: referensi yang salah arah (mis. env:SESSION_SECRET) tidak boleh terkirim keluar.
const TOKEN_RE = /^\d{5,20}:[A-Za-z0-9_-]{30,100}$/;
const CHAT_RE = /^-?\d{4,20}$/;

export type TelegramRefs = Pick<AlertConfig, "token_ref" | "recipient_ref">;

export class TelegramError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TelegramError";
  }
}

export class TelegramNotifier implements AlertNotifier {
  readonly name = "telegram" as const;
  readonly external = true;
  constructor(
    private readonly refs: TelegramRefs,
    private readonly env: Record<string, string | undefined> = process.env,
  ) {}

  private creds(): { token: string; chat: string } | null {
    const token = resolveSecret(this.refs.token_ref, this.env)?.trim();
    const chat = resolveSecret(this.refs.recipient_ref, this.env)?.trim();
    return token && chat && TOKEN_RE.test(token) && CHAT_RE.test(chat) ? { token, chat } : null;
  }
  ready(): boolean {
    return this.creds() !== null;
  }
  async send(a: AlertAction): Promise<void> {
    const { subject, body } = alertText(a);
    await this.sendText(`${subject}\n${body}`);
  }
  async sendText(text: string): Promise<void> {
    const c = this.creds();
    if (!c) throw new TelegramError("Telegram belum siap: rahasia token atau chat ID kosong atau bentuknya salah.");
    let status: number;
    let ok: boolean;
    try {
      const res = await fetch(`https://api.telegram.org/bot${c.token}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: c.chat, text }),
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      status = res.status;
      ok = res.ok && ((await res.json().catch(() => null)) as { ok?: boolean } | null)?.ok === true;
    } catch {
      throw new TelegramError("Telegram tidak dapat dihubungi (jaringan, batas waktu atau pengalihan).");
    }
    if (!ok) throw new TelegramError(`Telegram menolak pesan (HTTP ${status}).`);
  }
}
