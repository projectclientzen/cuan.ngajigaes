import { Pool, type PoolConfig } from "pg";
import { assertSafeDatabaseUrl, resolveDatabaseUrl } from "./url";

// Satu pool per proses (bertahan melewati HMR Next di dev).
const g = globalThis as { __ngPgPool?: Pool };

export function poolConfig(url: string): PoolConfig {
  return {
    connectionString: url, max: 10, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 5_000, application_name: "ngajigaes-app",
    // JIT mati: pada kueri 100.000 baris biaya kompilasinya (±100 ms) lebih besar dari hematnya.
    options: "-c work_mem=32MB -c jit=off",
  };
}

/** Pool singleton. Melempar bila DATABASE_URL tidak ada atau menunjuk server lokal 5432 di luar mode live. */
export function getPool(): Pool {
  if (g.__ngPgPool) return g.__ngPgPool;
  const url = resolveDatabaseUrl();
  if (!url) throw new Error("DATABASE_URL belum diatur. Jalankan `npm run db:up` atau isi DATABASE_URL.");
  assertSafeDatabaseUrl(url);
  const pool = new Pool(poolConfig(url));
  // Error pada klien menganggur tidak boleh mematikan proses.
  pool.on("error", (e) => console.error("[pg] error klien menganggur:", e.message));
  g.__ngPgPool = pool;
  return pool;
}

export async function closePool(): Promise<void> {
  const p = g.__ngPgPool;
  g.__ngPgPool = undefined;
  if (p) await p.end();
}
