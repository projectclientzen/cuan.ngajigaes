// Penentuan DATABASE_URL untuk skrip, worker dan pool. Tanpa dependensi pihak ketiga agar bisa dipakai tsx dan Next.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

/** Berkas yang ditulis `scripts/db-local.sh up`; berisi URL ke DB uji pada cluster lokal terisolasi. */
export const LOCAL_URL_FILE = ".pgdata/database-url";

export function localUrlFile(cwd = process.cwd()): string {
  return resolve(cwd, LOCAL_URL_FILE);
}

/** env DATABASE_URL, lalu berkas cluster lokal. null bila tidak ada. */
export function resolveDatabaseUrl(env: Record<string, string | undefined> = process.env, cwd = process.cwd()): string | null {
  const fromEnv = env.DATABASE_URL?.trim();
  if (fromEnv) return fromEnv;
  const f = localUrlFile(cwd);
  if (existsSync(f)) {
    const v = readFileSync(f, "utf8").trim();
    if (v) return v;
  }
  return null;
}

export function parseDbUrl(url: string): URL {
  const u = new URL(url);
  if (u.protocol !== "postgres:" && u.protocol !== "postgresql:") throw new Error("DATABASE_URL harus berskema postgres://");
  return u;
}

const LOCAL_HOSTS = new Set(["", "localhost", "127.0.0.1", "[::1]", "::1"]);

/**
 * Pagar pengaman: di luar mode live, tolak server PostgreSQL lokal pada port bawaan 5432
 * (kemungkinan besar milik pengguna). Server di host lain (CI/cloud) atau port lain diizinkan.
 * Pengecualian eksplisit: NG_ALLOW_LOCAL_5432=1.
 */
export function assertSafeDatabaseUrl(url: string, env: Record<string, string | undefined> = process.env): void {
  if (env.APP_MODE === "live") return;
  const u = parseDbUrl(url);
  const port = u.port || "5432";
  if (LOCAL_HOSTS.has(u.hostname) && port === "5432" && env.NG_ALLOW_LOCAL_5432 !== "1") {
    throw new Error(
      "DATABASE_URL menunjuk PostgreSQL lokal di port 5432 (milik pengguna). Pakai cluster uji terisolasi: " +
        "`npm run db:up` (port 54329), atau set NG_ALLOW_LOCAL_5432=1 bila server itu memang disiapkan untuk uji.",
    );
  }
}

/** Ganti nama database pada URL (untuk DB sementara dan koneksi pemeliharaan). */
export function withDatabase(url: string, dbName: string): string {
  const u = parseDbUrl(url);
  u.pathname = "/" + encodeURIComponent(dbName);
  return u.toString();
}

export function databaseName(url: string): string {
  return decodeURIComponent(parseDbUrl(url).pathname.replace(/^\//, ""));
}

/** URL tanpa kata sandi, aman untuk log. */
export function redactUrl(url: string): string {
  try {
    const u = parseDbUrl(url);
    if (u.password) u.password = "***";
    return u.toString();
  } catch {
    return "(URL tidak valid)";
  }
}
