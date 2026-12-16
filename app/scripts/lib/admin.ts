// Bantuan administrasi database untuk skrip dan tes: buat/hapus database dan koneksi pemeliharaan.
import { Client } from "pg";
import { databaseName, withDatabase } from "../../src/server/db/url";

const NAME_RE = /^[a-z][a-z0-9_]{0,62}$/;

function assertName(n: string): void {
  if (!NAME_RE.test(n)) throw new Error(`Nama database tidak valid: ${n}`);
}

async function withMaintenance<T>(url: string, fn: (c: Client) => Promise<T>): Promise<T> {
  const c = new Client({ connectionString: withDatabase(url, "postgres"), application_name: "ngajigaes-admin" });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

export async function databaseExists(url: string, name: string): Promise<boolean> {
  assertName(name);
  return withMaintenance(url, async (c) => (await c.query("select 1 from pg_database where datname = $1", [name])).rowCount === 1);
}

export async function createDatabase(url: string, name: string): Promise<void> {
  assertName(name);
  await withMaintenance(url, async (c) => {
    if ((await c.query("select 1 from pg_database where datname = $1", [name])).rowCount === 0) await c.query(`create database ${name}`);
  });
}

export async function dropDatabase(url: string, name: string): Promise<void> {
  assertName(name);
  await withMaintenance(url, (c) => c.query(`drop database if exists ${name} with (force)`));
}

/** Hapus dan buat ulang database yang ditunjuk URL (kosong, tanpa skema). */
export async function recreateDatabase(url: string): Promise<void> {
  const name = databaseName(url);
  await dropDatabase(url, name);
  await createDatabase(url, name);
}
