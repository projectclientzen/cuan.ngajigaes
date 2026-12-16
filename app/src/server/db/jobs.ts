// Antrean pekerjaan berbasis tabel `jobs` (migrasi 0008). Tanpa timer panjang di proses web.
import { rows, maybeOne, type Queryable } from "./tx";

export interface JobRow {
  id: string;
  store_id: string | null;
  queue: string;
  kind: string;
  payload: unknown;
  attempts: number;
  max_attempts: number;
}

export interface EnqueueInput {
  queue: string;
  kind: string;
  storeId?: string | null;
  payload?: unknown;
  /** Kunci deduplikasi per antrean, mis. `postpurchase:<order uuid>`. Kunci sama = tidak dibuat lagi. */
  dedupeKey?: string;
  runAt?: Date;
  maxAttempts?: number;
}

/** created=false bila kunci dedupe sudah ada. Panggil dalam transaksi yang sama dengan perubahan data pemicunya. */
export async function enqueue(q: Queryable, j: EnqueueInput): Promise<{ created: boolean; id: string | null }> {
  const r = await maybeOne<{ id: string }>(
    q,
    `insert into jobs (store_id, queue, kind, payload, dedupe_key, run_at, max_attempts)
     values ($1, $2, $3, $4::jsonb, $5, coalesce($6, now()), coalesce($7, 5))
     on conflict (queue, dedupe_key) where dedupe_key is not null do nothing
     returning id::text`,
    [j.storeId ?? null, j.queue, j.kind, JSON.stringify(j.payload ?? {}), j.dedupeKey ?? null, j.runAt ?? null, j.maxAttempts ?? null],
  );
  return { created: r !== null, id: r?.id ?? null };
}

/** Klaim sampai `limit` pekerjaan siap (SKIP LOCKED: beberapa worker aman berjalan bersamaan). */
export async function claim(q: Queryable, queue: string, workerId: string, limit = 10): Promise<JobRow[]> {
  return rows<JobRow>(
    q,
    `with c as (
       select id from jobs where queue = $1 and state = 'queued' and run_at <= now()
        order by run_at, id for update skip locked limit $3
     )
     update jobs j set state = 'running', locked_by = $2, locked_at = now(), attempts = j.attempts + 1
       from c where j.id = c.id
     returning j.id::text, j.store_id, j.queue, j.kind, j.payload, j.attempts, j.max_attempts`,
    [queue, workerId, limit],
  );
}

export async function complete(q: Queryable, id: string): Promise<void> {
  await q.query("update jobs set state = 'done', finished_at = now(), locked_by = null, locked_at = null where id = $1", [id]);
}

/** Gagal: jadwalkan ulang dengan backoff eksponensial (maks 1 jam) atau 'dead' bila percobaan habis. Pesan harus bebas PII dan rahasia. */
export async function fail(q: Queryable, id: string, error: string): Promise<void> {
  await q.query(
    `update jobs set last_error = left($2, 500), locked_by = null, locked_at = null,
            state = case when attempts >= max_attempts then 'dead' else 'queued' end,
            run_at = now() + make_interval(secs => least(3600, 5 * power(2, attempts)::int)),
            finished_at = case when attempts >= max_attempts then now() else null end
      where id = $1`,
    [id, error],
  );
}

/** Kembalikan pekerjaan 'running' yang terkunci lebih lama dari `olderThanSec` (worker mati). */
export async function requeueStale(q: Queryable, queue: string, olderThanSec = 300): Promise<number> {
  const r = await q.query(
    `update jobs set state = 'queued', locked_by = null, locked_at = null
      where queue = $1 and state = 'running' and locked_at < now() - make_interval(secs => $2)`,
    [queue, olderThanSec],
  );
  return r.rowCount ?? 0;
}
