// Kanal alarm (Fase A2). Antarmuka satu arah dengan tiga adaptor:
//  - RecordingNotifier: bawaan dan SATU-SATUNYA yang aktif di demo/test. Hanya mencatat; tidak ada yang keluar dari proses.
//  - TelegramNotifier (telegram.ts): kanal pilihan pemilik (23 Des 2026). Hanya di balik gerbang alertsUnlocked.
//  - LockedEmailNotifier: ADA tetapi TERKUNCI, tanpa satu pun kode jaringan.
// Kredensial (token, chat ID, alamat) hanya lewat secret_ref.
import { alertText, type AlertAction, type AlertChannelKind, type AlertConfig } from "@/domain/alerts";
import { getEnv, type Env } from "@/server/env";
import { TelegramNotifier } from "./telegram";

export class AlertsLockedError extends Error {
  constructor(message = "Kanal alarm terkunci.") {
    super(message);
    this.name = "AlertsLockedError";
  }
}

export interface AlertNotifier {
  readonly name: AlertChannelKind;
  /** true = pesan benar-benar keluar dari proses. Perekam selalu false. */
  readonly external: boolean;
  ready(): boolean;
  send(a: AlertAction): Promise<void>;
}

export interface RecordedAlert {
  at: Date;
  kind: AlertAction["kind"];
  severity: AlertAction["severity"];
  subject: string;
  body: string;
}

export class RecordingNotifier implements AlertNotifier {
  readonly name = "recorder" as const;
  readonly external = false;
  readonly sent: RecordedAlert[] = [];
  constructor(private readonly clock: () => Date = () => new Date()) {}
  ready(): boolean {
    return true;
  }
  async send(a: AlertAction): Promise<void> {
    this.sent.push({ at: this.clock(), kind: a.kind, severity: a.severity, ...alertText(a) });
  }
  reset(): void {
    this.sent.length = 0;
  }
}

export class LockedEmailNotifier implements AlertNotifier {
  readonly name = "email" as const;
  readonly external = true;
  ready(): boolean {
    return false;
  }
  async send(): Promise<void> {
    throw new AlertsLockedError("Kanal email terkunci: belum ada keputusan pemilik dan validasi pengirim.");
  }
}

const g = globalThis as { __ngAlertRecorder?: RecordingNotifier };

/** Perekam bersama per proses (demo dan test). */
export function recordingNotifier(): RecordingNotifier {
  return (g.__ngAlertRecorder ??= new RecordingNotifier());
}

/** Gerbang tunggal untuk kanal luar: hanya live dengan ALERTS_ENABLED dan CONNECTORS_ENABLED sekaligus. */
export function alertsUnlocked(env: Pick<Env, "mode" | "alertsEnabled" | "connectorsEnabled">): boolean {
  return env.mode === "live" && env.alertsEnabled && env.connectorsEnabled;
}

/**
 * Demo/test SELALU perekam, walau konfigurasi atau env keliru (env.ts sudah memaksa flag mati; ini lapisan kedua).
 * Live: kanal yang dipilih hanya aktif bila flag terbuka. Email tetap terkunci.
 */
export function selectNotifier(cfg: Pick<AlertConfig, "channel"> & Partial<Pick<AlertConfig, "token_ref" | "recipient_ref">>, env: Pick<Env, "mode" | "alertsEnabled" | "connectorsEnabled"> = getEnv()): AlertNotifier {
  if (env.mode !== "live" || !alertsUnlocked(env) || cfg.channel === "recorder") return recordingNotifier();
  return cfg.channel === "email" ? new LockedEmailNotifier() : new TelegramNotifier({ token_ref: cfg.token_ref ?? null, recipient_ref: cfg.recipient_ref ?? null });
}
