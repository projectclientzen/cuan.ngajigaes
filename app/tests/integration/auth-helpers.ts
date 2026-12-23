import { Pool } from "pg";
import { base32Decode, totp } from "../../src/server/auth-mfa";

export const SECRET = "integrasi-auth-secret-0123456789abcdef-xyz";
export const MFA_KEY = Buffer.alloc(32, 5);

/** Atur env untuk modul aplikasi (getEnv() baru dibaca saat pertama dipakai, jadi panggil sebelum tes berjalan). */
export function useTestMode(databaseUrl: string): void {
  process.env.APP_MODE = "test";
  process.env.SESSION_SECRET = SECRET;
  process.env.MFA_ENCRYPTION_KEY = MFA_KEY.toString("base64");
  process.env.DATABASE_URL = databaseUrl;
}

export const newPool = (url: string) => new Pool({ connectionString: url, max: 4 });

export const url = (path: string) => `http://localhost/api/v1${path}`;
export const get = (path: string, headers: Record<string, string> = {}) => new Request(url(path), { headers });
export const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  new Request(url(path), { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
export const params = (id: string) => ({ params: Promise.resolve({ id }) });

/** Kode TOTP valid untuk rahasia base32 pada waktu tertentu. */
export const codeAt = (secretB32: string, nowMs = Date.now()) => totp(base32Decode(secretB32), nowMs);

/**
 * Sesi yang lolos authenticator saat masuk tetapi sudah tidak segar: gerbang sesi pemilik (R-48) terbuka, aksi sensitif
 * tetap menuntut verifikasi baru.
 */
export const lolosMfa = (pool: Pool, sessionId: string) => pool.query("update auth_sessions set mfa_verified_at = now() - interval '1 day' where id = $1", [sessionId]);

export interface FakeSession {
  [k: string]: unknown;
  save(): Promise<void>;
  destroy(): void;
}

export function fakeSession(): FakeSession {
  const s: FakeSession = {
    async save() {},
    destroy() {
      for (const k of Object.keys(s)) if (typeof s[k] !== "function") delete s[k];
    },
  };
  return s;
}
