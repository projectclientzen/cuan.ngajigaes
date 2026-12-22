import type { Pool, PoolClient, QueryResult, QueryResultRow } from "pg";
import { getPool } from "./pool";

/** Pool atau klien dalam transaksi. */
export interface Queryable {
  query<R extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]): Promise<QueryResult<R>>;
}

/** Jalankan fn dalam satu transaksi (BEGIN/COMMIT, ROLLBACK bila fn melempar). */
export async function withTx<T>(fn: (tx: PoolClient) => Promise<T>, pool: Pool = getPool()): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const out = await fn(client);
    await client.query("COMMIT");
    return out;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}

/**
 * withTx yang diulang (maks 3 kali) bila PostgreSQL membatalkannya karena deadlock (40P01). Hanya untuk fn yang
 * efeknya murni di database: percobaan yang gagal sudah di-rollback penuh, efek luar tidak.
 */
export async function withTxRetry<T>(fn: (tx: PoolClient) => Promise<T>, pool: Pool = getPool()): Promise<T> {
  for (let retry = 0; ; retry++) {
    try {
      return await withTx(fn, pool);
    } catch (e) {
      if (retry >= 3 || pgCode(e) !== "40P01") throw e;
      await new Promise((done) => setTimeout(done, 10 + Math.random() * 50));
    }
  }
}

/** Seluruh baris hasil dengan tipe baris. */
export async function rows<R extends QueryResultRow>(q: Queryable, text: string, values: unknown[] = []): Promise<R[]> {
  return (await q.query<R>(text, values)).rows;
}

/** Tepat satu baris atau null; melempar bila lebih dari satu. */
export async function maybeOne<R extends QueryResultRow>(q: Queryable, text: string, values: unknown[] = []): Promise<R | null> {
  const r = await rows<R>(q, text, values);
  if (r.length > 1) throw new Error("Kueri mengembalikan lebih dari satu baris.");
  return r[0] ?? null;
}

/** Konversi int8 (string dari pg) ke number aman; melempar bila melewati batas integer aman. */
export function toSafeInt(v: string | number | null | undefined): number {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isSafeInteger(n)) throw new Error(`Nilai bukan bilangan bulat aman: ${String(v)}`);
  return n;
}

/** Kode SQLSTATE dari error pg, mis. 23505 unik, 23503 FK, 23514 check. */
export function pgCode(e: unknown): string | undefined {
  return typeof e === "object" && e !== null && "code" in e ? String((e as { code: unknown }).code) : undefined;
}
