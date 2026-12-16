// Retensi change_outbox: baris lebih tua dari 7 hari dihapus. Pelanggan yang tertinggal melewati batas ini menerima `resync`
// (stream.ts membandingkan revisi klien dengan revisi tertua yang tersisa). Penghitung revisi toko (store_revisions) tidak disentuh.
import type { Queryable } from "@/server/db/tx";
import { enqueue } from "@/server/db/jobs";

export const OUTBOX_RETENTION_DAYS = 7;
export const RETENTION_QUEUE = "outbox";
export const RETENTION_KIND = "retention";
const CHUNK = 5000;

/** Hapus bertahap (tanpa mengunci tabel lama). Mengembalikan jumlah baris dihapus. `now` dapat diatur untuk uji. */
export async function purgeOutbox(q: Queryable, days = OUTBOX_RETENTION_DAYS, now?: Date): Promise<number> {
  let total = 0;
  for (;;) {
    const r = await q.query(
      `delete from change_outbox where id in (
         select id from change_outbox where committed_at < coalesce($2::timestamptz, now()) - make_interval(days => $1) limit ${CHUNK}
       )`,
      [days, now ?? null],
    );
    const n = r.rowCount ?? 0;
    total += n;
    if (n < CHUNK) return total;
  }
}

/** Kunci per hari (UTC) agar satu pekerjaan per hari walau banyak proses menjadwalkan. */
export const retentionKey = (d: Date): string => `outbox-retention:${d.toISOString().slice(0, 10)}`;

/** Jadwalkan pembersihan: sekarang (awal) atau besok 20.00 UTC = 03.00 WIB (berikutnya). Idempoten per hari. */
export async function scheduleRetention(q: Queryable, now = new Date(), next = false): Promise<boolean> {
  const at = new Date(now);
  if (next) {
    at.setUTCDate(at.getUTCDate() + 1);
    at.setUTCHours(20, 0, 0, 0);
  }
  return (await enqueue(q, { queue: RETENTION_QUEUE, kind: RETENTION_KIND, dedupeKey: retentionKey(at), runAt: at, maxAttempts: 5 })).created;
}
