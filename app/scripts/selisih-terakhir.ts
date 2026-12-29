// npm run ops:selisih — run rekonsiliasi harian terakhir per toko: status, selisih, alasan dan ID order Scalev untuk
// dicek pemilik di Scalev. Hanya baca; tanpa nama, nomor atau nilai order.
import { Client } from "pg";
import { assertSafeDatabaseUrl, resolveDatabaseUrl } from "../src/server/db/url";
import type { ReconcileCounts } from "../src/server/scalev/reconcile";

async function main() {
  const url = resolveDatabaseUrl();
  if (!url) throw new Error("DATABASE_URL belum diatur.");
  assertSafeDatabaseUrl(url);
  const c = new Client({ connectionString: url, application_name: "ngajigaes-ops-selisih" });
  await c.connect();
  try {
    const { rows } = await c.query<{ code: string; mode: string; status: string; waktu: string; result: Partial<ReconcileCounts> | null }>(
      `select distinct on (c.id) s.code, c.mode, r.status, to_char(r.started_at at time zone 'Asia/Jakarta', 'YYYY-MM-DD HH24:MI') as waktu, r.result
         from sync_runs r join connections c on c.id = r.connection_id join stores s on s.id = c.store_id
        where r.kind = 'nightly' and r.finished_at is not null and c.provider = 'scalev'
        order by c.id, r.started_at desc`,
    );
    if (rows.length === 0) console.log("Belum ada run rekonsiliasi harian.");
    for (const r of rows) {
      const h = r.result ?? {};
      const alasan = Object.entries(h.alasan ?? {}).map(([k, n]) => `${k} ${n}`).join(", ");
      console.log(`${r.code} (${r.mode}): ${r.waktu} WIB, ${r.status}, selisih ${h.selisih ?? "?"}${alasan ? ` (${alasan})` : ""}, gagal ${h.gagal ?? "?"}`);
      for (const x of h.rincian ?? []) console.log(`  ${x.order}  ${x.alasan}`);
      if ((h.selisih ?? 0) > 0 && !h.rincian?.length) console.log("  rincian belum tersimpan (run sebelum perbaikan; tunggu run 02.30 berikutnya)");
      else if ((h.selisih ?? 0) > (h.rincian?.length ?? 0)) console.log(`  … ${h.selisih! - h.rincian!.length} order lain tidak dicantumkan`);
    }
  } finally {
    await c.end();
  }
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
