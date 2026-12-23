// Migrasi tertunda: berkas di db/migrations dibanding tabel schema_migrations. Hanya baca; hanya nomor, tanpa path atau nama berkas.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { Pool } from "pg";

export interface MigrationStatus {
  pending: number;
  /** Nomor empat digit, mis. "0960"; null bila belum ada satu pun. */
  latest_applied: string | null;
  latest_available: string | null;
}

const nomor = (names: string[]): string | null => names.sort().at(-1)?.slice(0, 4) ?? null;

/** Melempar bila folder migrasi tidak terbaca atau kosong: "tidak tahu" tidak boleh dilaporkan sebagai "0 tertunda". */
export async function migrationStatus(q: Pick<Pool, "query">, dir = join(/*turbopackIgnore: true*/ process.cwd(), "db/migrations")): Promise<MigrationStatus> {
  const files = readdirSync(/*turbopackIgnore: true*/ dir).filter((f) => f.endsWith(".sql"));
  if (!files.length) throw new Error("Berkas migrasi tidak ditemukan.");
  const ada = (await q.query<{ ada: boolean }>("select to_regclass('schema_migrations') is not null as ada")).rows[0]!.ada;
  const applied = ada ? (await q.query<{ name: string }>("select name from schema_migrations")).rows.map((r) => r.name) : [];
  const done = new Set(applied);
  return { pending: files.filter((f) => !done.has(f)).length, latest_applied: nomor(applied), latest_available: nomor(files) };
}

/** Satu baris peringatan saat proses mulai. Tidak pernah melempar. */
export async function warnPendingMigrations(proses: string, q: Pick<Pool, "query">): Promise<void> {
  try {
    const s = await migrationStatus(q);
    if (s.pending > 0) console.warn(`[${proses}] PERINGATAN: ${s.pending} migrasi database tertunda (terpasang ${s.latest_applied ?? "-"}, tersedia ${s.latest_available}). Cadangkan lalu jalankan npm run db:migrate.`);
  } catch {
    console.warn(`[${proses}] PERINGATAN: status migrasi database tidak dapat diperiksa.`);
  }
}
