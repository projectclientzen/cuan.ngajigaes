import { hkdfSync, randomBytes } from "node:crypto";
import { z } from "zod";

const flag = z
  .enum(["true", "false", "1", "0", ""])
  .optional()
  .transform((v) => v === "true" || v === "1");

const schema = z.object({
  APP_MODE: z.enum(["demo", "test", "live"]).optional(),
  SESSION_SECRET: z.string().optional(),
  DATABASE_URL: z.string().optional(),
  MFA_ENCRYPTION_KEY: z.string().optional(),
  IDENTITY_KEY: z.string().optional(),
  WOOWA_SEND_ENABLED: flag,
  CONNECTORS_ENABLED: flag,
  ALERTS_ENABLED: flag,
  META_PURCHASE_VALUE_VALIDATED: flag,
  RECONCILE_POSTPURCHASE_MAX_AGE_HOURS: z.string().optional(),
});

export type AppMode = "demo" | "test" | "live";

export interface Env {
  mode: AppMode;
  /** true selama bukan live: data sintetis dan label "Data simulasi". */
  simulation: boolean;
  sessionSecret: string;
  databaseUrl: string | null;
  /** Kunci AES-256 (32 byte) untuk rahasia TOTP. Live wajib mengisi MFA_ENCRYPTION_KEY; demo/test menurunkan dari sessionSecret. */
  mfaKey: Buffer;
  /** Selalu false di demo/test walau flag true. */
  woowaSendEnabled: boolean;
  /** Selalu false di demo/test walau flag true. */
  connectorsEnabled: boolean;
  /** Pengiriman alarm ke kanal luar (email, Telegram). Selalu false di demo/test; live tetap butuh CONNECTORS_ENABLED dan kanal yang sudah diputuskan pemilik. */
  alertsEnabled: boolean;
  /** true setelah pemilik/Hermes mencocokkan nilai pembelian Meta live dengan Ads Manager. Bawaan mati. */
  metaPurchaseValueValidated: boolean;
  /** Batas usia (jam sejak paid_at) agar order hasil rekonsiliasi masih mendapat job pascapembelian. Bawaan 24. */
  reconcilePostpurchaseMaxAgeHours: number;
}

const g = globalThis as { __ngDevSecret?: string };

/**
 * MFA_ENCRYPTION_KEY = base64 dari tepat 32 byte (contoh: `openssl rand -base64 32`).
 * Bila kosong (hanya demo/test) kunci diturunkan dari SESSION_SECRET lewat HKDF; rahasia TOTP di DB uji
 * tidak terbaca lagi bila SESSION_SECRET berganti.
 */
function parseMfaKey(raw: string | undefined, sessionSecret: string): Buffer {
  const v = raw?.trim();
  if (!v) return Buffer.from(hkdfSync("sha256", sessionSecret, "ngajigaes", "mfa-encryption-key", 32));
  const key = Buffer.from(v, "base64");
  if (key.length !== 32 || key.toString("base64").replace(/=+$/, "") !== v.replace(/=+$/, "")) {
    throw new Error("MFA_ENCRYPTION_KEY harus base64 dari tepat 32 byte.");
  }
  return key;
}

const PLACEHOLDER_RE = /(change.?me|ganti|secret|passw|example|contoh|placeholder|default|rahasia|not-for-use|e2e-only|replace|your-|isi-dengan|ngajigaes)/i;

/**
 * Alasan sebuah rahasia dianggap lemah, atau null. Hanya dipakai di mode live: panjang cukup belum berarti acak.
 * Menolak karakter yang diulang, entropi karakter rendah, pola berulang dan kata contoh/placeholder.
 */
export function weakSecretReason(value: string, minDistinct = 10): string | null {
  const v = value.trim();
  if (new Set(v).size < minDistinct) return `hanya ${new Set(v).size} karakter berbeda (minimal ${minDistinct})`;
  for (let period = 1; period <= v.length / 3; period++) {
    if (v.length % period === 0 && v.slice(0, period).repeat(v.length / period) === v) return "pola berulang";
  }
  if (PLACEHOLDER_RE.test(v)) return "memuat kata contoh atau placeholder";
  return null;
}

/** Parse dan validasi env. Live tanpa konfigurasi wajib melempar error, tidak jatuh ke demo. */
export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const raw = Object.fromEntries(Object.entries(source).filter(([k]) => k in schema.shape));
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new Error("Konfigurasi env tidak valid: " + parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; "));
  }
  const e = parsed.data;
  const production = source.NODE_ENV === "production";
  if (!e.APP_MODE && production) {
    throw new Error("APP_MODE wajib diisi (demo|test|live) saat NODE_ENV=production.");
  }
  const mode: AppMode = e.APP_MODE ?? "demo";
  const secret = e.SESSION_SECRET?.trim() || "";
  if (secret && secret.length < 32) throw new Error("SESSION_SECRET minimal 32 karakter.");

  if (mode === "live") {
    const identity = e.IDENTITY_KEY?.trim() ?? "";
    const missing = [!secret && "SESSION_SECRET", !e.DATABASE_URL && "DATABASE_URL", !e.MFA_ENCRYPTION_KEY?.trim() && "MFA_ENCRYPTION_KEY", !identity && "IDENTITY_KEY"].filter(Boolean);
    if (missing.length) throw new Error(`Mode live butuh ${missing.join(", ")}.`);
    const weakSession = weakSecretReason(secret);
    if (weakSession) throw new Error(`SESSION_SECRET terlalu lemah untuk mode live: ${weakSession}. Buat dengan \`openssl rand -base64 48\`.`);
    // Kunci MFA: periksa byte hasil decode (acak 32 byte punya hampir 30 nilai berbeda; <12 berarti terlalu teratur).
    const mfaBytes = Buffer.from(e.MFA_ENCRYPTION_KEY!.trim(), "base64");
    if (new Set(mfaBytes).size < 12) throw new Error("MFA_ENCRYPTION_KEY terlalu lemah untuk mode live: byte terlalu teratur. Buat dengan `openssl rand -base64 32`.");
    // Diperiksa saat start, bukan hanya saat nomor pertama di-hash (woowa/identity.ts).
    if (identity.length < 32) throw new Error("IDENTITY_KEY minimal 32 karakter.");
    const weakIdentity = weakSecretReason(identity);
    if (weakIdentity) throw new Error(`IDENTITY_KEY terlalu lemah untuk mode live: ${weakIdentity}. Buat dengan \`openssl rand -base64 48\`.`);
    if (/GANTI/.test(e.DATABASE_URL!)) throw new Error("DATABASE_URL masih memuat nilai contoh (GANTI_...).");
  }

  // Demo/test boleh memakai secret acak per proses; sesi hilang saat proses mulai ulang.
  const sessionSecret = secret || (g.__ngDevSecret ??= randomBytes(32).toString("base64"));
  const simulation = mode !== "live";
  const mfaKey = parseMfaKey(e.MFA_ENCRYPTION_KEY, sessionSecret);
  const ageRaw = e.RECONCILE_POSTPURCHASE_MAX_AGE_HOURS?.trim();
  const maxAge = ageRaw ? Number(ageRaw) : 24;
  if (!Number.isFinite(maxAge) || maxAge <= 0 || maxAge > 24 * 30) {
    throw new Error("RECONCILE_POSTPURCHASE_MAX_AGE_HOURS harus angka lebih dari 0 dan paling banyak 720.");
  }
  return {
    mode,
    simulation,
    sessionSecret,
    databaseUrl: e.DATABASE_URL || null,
    mfaKey,
    woowaSendEnabled: simulation ? false : e.WOOWA_SEND_ENABLED,
    connectorsEnabled: simulation ? false : e.CONNECTORS_ENABLED,
    alertsEnabled: simulation ? false : e.ALERTS_ENABLED,
    metaPurchaseValueValidated: e.META_PURCHASE_VALUE_VALIDATED,
    reconcilePostpurchaseMaxAgeHours: maxAge,
  };
}

let cached: Env | undefined;
export function getEnv(): Env {
  return (cached ??= loadEnv());
}
