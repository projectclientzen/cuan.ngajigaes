import { randomBytes } from "node:crypto";
import { Client, type QueryResult, type QueryResultRow } from "pg";
import { createDatabase, dropDatabase } from "../../scripts/lib/admin";
import { withDatabase } from "../../src/server/db/url";

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function tempDatabase(serverUrl: string): Promise<{ url: string; name: string; drop: () => Promise<void> }> {
  const name = `ng_it_${process.pid}_${randomBytes(3).toString("hex")}`;
  await createDatabase(serverUrl, name);
  return { url: withDatabase(serverUrl, name), name, drop: () => dropDatabase(serverUrl, name) };
}

export async function connect(url: string): Promise<Client> {
  const c = new Client({ connectionString: url });
  await c.connect();
  return c;
}

/** Jalankan fn dalam transaksi yang SELALU dibatalkan; berguna untuk uji constraint. */
export async function rolledBack<T>(url: string, fn: (c: Client) => Promise<T>): Promise<T> {
  const c = await connect(url);
  try {
    await c.query("BEGIN");
    return await fn(c);
  } finally {
    await c.query("ROLLBACK").catch(() => undefined);
    await c.end();
  }
}

/** Harapkan kueri gagal dengan SQLSTATE tertentu. Memakai savepoint agar transaksi tetap dapat dipakai. */
export async function expectPgError(c: Client, code: string, sql: string, values: unknown[] = []): Promise<void> {
  await c.query("SAVEPOINT t");
  try {
    await c.query(sql, values);
  } catch (e) {
    await c.query("ROLLBACK TO SAVEPOINT t");
    const got = (e as { code?: string }).code;
    if (got !== code) throw new Error(`Diharapkan SQLSTATE ${code}, dapat ${got}: ${(e as Error).message}`);
    return;
  }
  throw new Error(`Diharapkan SQLSTATE ${code} tetapi kueri berhasil: ${sql}`);
}

export async function one<R extends QueryResultRow>(c: Client, sql: string, values: unknown[] = []): Promise<R> {
  const r: QueryResult<R> = await c.query<R>(sql, values);
  if (r.rows.length !== 1) throw new Error(`Diharapkan 1 baris, dapat ${r.rows.length}`);
  return r.rows[0]!;
}
