import type { Queryable } from "./db/tx";

/**
 * Pembatas laju bertahap di tabel auth_attempts (PRD 18: pembatasan permintaan).
 * Setelah `threshold` kegagalan dalam jendela `windowSec`, bucket dikunci `baseSec` detik; setiap kegagalan
 * berikutnya (setelah kunci lewat) menggandakan kunci sampai `maxSec`. Berhasil menghapus bucket akun.
 */
export interface LimitPolicy {
  threshold: number;
  baseSec: number;
  maxSec: number;
  windowSec: number;
}

/** Per akun (termasuk login yang tidak ada, agar keberadaan akun tidak terbuka). */
export const ACCOUNT_POLICY: LimitPolicy = { threshold: 5, baseSec: 30, maxSec: 900, windowSec: 900 };
/** Per alamat klien, lebih longgar karena beberapa pengguna dapat berbagi satu alamat. */
export const IP_POLICY: LimitPolicy = { threshold: 20, baseSec: 60, maxSec: 900, windowSec: 900 };
/** Kode MFA per pengguna. */
export const MFA_POLICY: LimitPolicy = { threshold: 5, baseSec: 30, maxSec: 900, windowSec: 900 };

/** Sisa detik penguncian terpanjang di antara bucket; 0 bila tidak terkunci. */
export async function retryAfterSec(q: Queryable, buckets: string[], now: Date): Promise<number> {
  if (buckets.length === 0) return 0;
  const r = await q.query<{ sec: string | null }>(
    `select max(ceil(extract(epoch from (blocked_until - $2::timestamptz))))::int8 as sec
       from auth_attempts where bucket = any($1::text[]) and blocked_until > $2::timestamptz`,
    [buckets, now],
  );
  return Number(r.rows[0]?.sec ?? 0);
}

/**
 * Inti bersama (login/MFA dan batas API di rate-limit.ts): tambah satu hitungan secara atomik pada jendela tetap.
 * Jendela baru dimulai bila yang lama habis dan bucket tidak sedang dikunci.
 */
export async function countHit(q: Queryable, bucket: string, windowSec: number, now: Date): Promise<{ attempts: number; windowStart: Date }> {
  const cutoff = new Date(now.getTime() - windowSec * 1000);
  const r = await q.query<{ attempts: number; window_start: Date }>(
    `insert into auth_attempts (bucket, window_start, attempts) values ($1, $2::timestamptz, 1)
     on conflict (bucket) do update set
       attempts = case when auth_attempts.window_start <= $3::timestamptz and coalesce(auth_attempts.blocked_until, '-infinity') <= $2::timestamptz
                       then 1 else auth_attempts.attempts + 1 end,
       window_start = case when auth_attempts.window_start <= $3::timestamptz and coalesce(auth_attempts.blocked_until, '-infinity') <= $2::timestamptz
                           then $2::timestamptz else auth_attempts.window_start end
     returning attempts, window_start`,
    [bucket, now, cutoff],
  );
  return { attempts: r.rows[0]!.attempts, windowStart: r.rows[0]!.window_start };
}

/** Catat satu kegagalan dan kunci bila melewati ambang. Mengembalikan jumlah kegagalan dalam jendela dan waktu kunci (bila ada). */
export async function recordFailure(q: Queryable, bucket: string, policy: LimitPolicy, now: Date): Promise<{ attempts: number; blockedUntil: Date | null }> {
  const { attempts } = await countHit(q, bucket, policy.windowSec, now);
  if (attempts < policy.threshold) return { attempts, blockedUntil: null };
  const sec = Math.min(policy.baseSec * 2 ** (attempts - policy.threshold), policy.maxSec);
  const blockedUntil = new Date(now.getTime() + sec * 1000);
  await q.query("update auth_attempts set blocked_until = $2::timestamptz where bucket = $1", [bucket, blockedUntil]);
  return { attempts, blockedUntil };
}

export async function clearBucket(q: Queryable, bucket: string): Promise<void> {
  await q.query("delete from auth_attempts where bucket = $1", [bucket]);
}
