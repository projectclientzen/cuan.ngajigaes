import { randomBytes } from "node:crypto";
import { z } from "zod";

const flag = z
  .enum(["true", "false", "1", "0", ""])
  .optional()
  .transform((v) => v === "true" || v === "1");

const schema = z.object({
  APP_MODE: z.enum(["demo", "test", "live"]).optional(),
  SESSION_SECRET: z.string().optional(),
  DATABASE_URL: z.string().optional(),
  WOOWA_SEND_ENABLED: flag,
  CONNECTORS_ENABLED: flag,
});

export type AppMode = "demo" | "test" | "live";

export interface Env {
  mode: AppMode;
  /** true selama bukan live: data sintetis dan label "Data simulasi". */
  simulation: boolean;
  sessionSecret: string;
  databaseUrl: string | null;
  /** Selalu false di demo/test walau flag true. */
  woowaSendEnabled: boolean;
  /** Selalu false di demo/test walau flag true. */
  connectorsEnabled: boolean;
}

const g = globalThis as { __ngDevSecret?: string };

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
    const missing = [!secret && "SESSION_SECRET", !e.DATABASE_URL && "DATABASE_URL"].filter(Boolean);
    if (missing.length) throw new Error(`Mode live butuh ${missing.join(", ")}.`);
  }

  // Demo/test boleh memakai secret acak per proses; sesi hilang saat proses mulai ulang.
  const sessionSecret = secret || (g.__ngDevSecret ??= randomBytes(32).toString("base64"));
  const simulation = mode !== "live";
  return {
    mode,
    simulation,
    sessionSecret,
    databaseUrl: e.DATABASE_URL || null,
    woowaSendEnabled: simulation ? false : e.WOOWA_SEND_ENABLED,
    connectorsEnabled: simulation ? false : e.CONNECTORS_ENABLED,
  };
}

let cached: Env | undefined;
export function getEnv(): Env {
  return (cached ??= loadEnv());
}
