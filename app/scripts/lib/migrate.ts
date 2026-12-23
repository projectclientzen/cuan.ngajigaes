// Runner migrasi SQL berurutan. Tiap berkas satu transaksi, checksum SHA-256, berkas yang sudah
// diterapkan tidak boleh berubah atau hilang. Berkas tidak boleh berisi BEGIN/COMMIT sendiri.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Client } from "pg";

export const MIGRATIONS_DIR = resolve(process.cwd(), "db/migrations");
const NAME_RE = /^\d{4}_[a-z0-9_]+\.sql$/;
// Kunci advisory agar dua proses migrasi tidak berjalan bersamaan.
const LOCK_KEY = 7_265_001;

export interface MigrationFile {
  name: string;
  sql: string;
  checksum: string;
}

export interface MigrateResult {
  applied: string[];
  skipped: string[];
}

export function loadMigrations(dir = MIGRATIONS_DIR): MigrationFile[] {
  const names = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  const bad = names.filter((n) => !NAME_RE.test(n));
  if (bad.length) throw new Error(`Nama berkas migrasi tidak valid (pola NNNN_nama.sql): ${bad.join(", ")}`);
  const prefixes = new Map<string, string>();
  return names.map((name) => {
    const sql = readFileSync(resolve(dir, name), "utf8");
    if (/^[ \t]*(begin|commit|rollback|start transaction)[ \t]*(;|transaction\b|work\b)/im.test(sql)) throw new Error(`${name}: jangan menulis BEGIN/COMMIT, runner sudah memakai transaksi.`);
    const prefix = name.slice(0, 4);
    const dup = prefixes.get(prefix);
    if (dup) throw new Error(`Nomor migrasi ganda ${prefix}: ${dup} dan ${name}`);
    prefixes.set(prefix, name);
    return { name, sql, checksum: createHash("sha256").update(sql).digest("hex") };
  });
}

export async function migrate(url: string, opts: { dir?: string; log?: (m: string) => void } = {}): Promise<MigrateResult> {
  const log = opts.log ?? (() => undefined);
  const files = loadMigrations(opts.dir);
  const client = new Client({ connectionString: url, application_name: "ngajigaes-migrate" });
  await client.connect();
  try {
    await client.query("select pg_advisory_lock($1)", [LOCK_KEY]);
    await client.query(`create table if not exists schema_migrations (
      name text primary key,
      checksum text not null,
      applied_at timestamptz not null default now()
    )`);
    const done = new Map<string, string>(
      (await client.query<{ name: string; checksum: string }>("select name, checksum from schema_migrations")).rows.map((r) => [r.name, r.checksum]),
    );
    const known = new Set(files.map((f) => f.name));
    for (const name of done.keys()) {
      if (!known.has(name)) throw new Error(`Migrasi ${name} sudah diterapkan tetapi berkasnya tidak ada.`);
    }
    for (const f of files) {
      const prev = done.get(f.name);
      if (prev !== undefined && prev !== f.checksum) {
        throw new Error(`Migrasi ${f.name} berubah setelah diterapkan (checksum berbeda). Buat migrasi baru, jangan ubah yang lama.`);
      }
    }
    const result: MigrateResult = { applied: [], skipped: [] };
    for (const f of files) {
      if (done.has(f.name)) {
        result.skipped.push(f.name);
        continue;
      }
      try {
        await client.query("BEGIN");
        await client.query(f.sql);
        await client.query("insert into schema_migrations (name, checksum) values ($1, $2)", [f.name, f.checksum]);
        await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw new Error(`Migrasi ${f.name} gagal: ${e instanceof Error ? e.message : String(e)}`);
      }
      log(`diterapkan ${f.name}`);
      result.applied.push(f.name);
    }
    // Tabel baru sudah ter-grant lewat default privileges; ini menerapkan ulang pengetatannya (append-only) bagi migrasi baru.
    if (result.applied.length && (await client.query("select to_regprocedure('ng_apply_role_grants()') is not null as ada")).rows[0].ada) {
      await client.query("select ng_apply_role_grants()");
    }
    return result;
  } finally {
    await client.query("select pg_advisory_unlock($1)", [LOCK_KEY]).catch(() => undefined);
    await client.end();
  }
}
