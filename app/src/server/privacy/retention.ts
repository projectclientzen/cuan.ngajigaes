// Pembersih retensi data pribadi (PRD 18, Fase A3). PostgreSQL saja; demo tidak menyimpan data jangka panjang.
// Idempoten (menjalankan dua kali tidak mengubah hasil kedua), mendukung dry-run (hitung dengan WHERE yang sama, tanpa menulis),
// satu transaksi per kelompok baris, dan setiap jenis yang menghapus atau menyamarkan sesuatu tercatat di audit_log.
// Masa simpan dibaca dari ops_settings `retention.policy`; tanpa keputusan pemilik berlaku USULAN (menunggu keputusan pemilik).
import { readdir, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { Pool } from "pg";
import { cutoffFor, PROPOSED_RETENTION, RETENTION_KINDS, RETENTION_SPECS, retentionPolicySchema, type RetentionDays, type RetentionKind } from "@/domain/retention";
import { audit } from "@/server/audit";
import { getPool } from "@/server/db/pool";
import { withTx, type Queryable } from "@/server/db/tx";
import { pgSettings, recordBeat, type StoredSetting } from "@/server/ops/settings";

export const RETENTION_SETTING_KEY = "retention.policy";
const RETENTION_LOCK = "ngajigaes:retention";
const BATCH = 5000;
export const REDACTED_PAYLOAD = '{"redacted":true}';
const DONE_INBOX = "('applied','ignored','quarantined')";
const TERMINAL_MESSAGE = "('delivered','read','replied','blocked','failed','cancelled')";

export async function loadRetentionPolicy(q: Queryable): Promise<StoredSetting<RetentionDays>> {
  return pgSettings(q).get(RETENTION_SETTING_KEY, retentionPolicySchema, PROPOSED_RETENTION);
}

export interface RetentionResult {
  kind: RetentionKind;
  action: "hapus" | "samarkan";
  days: number;
  cutoff: string;
  /** Jumlah baris (atau berkas) yang dihapus/disamarkan; pada dry-run, yang akan terkena. */
  count: number;
}
export interface RetentionRun {
  at: Date;
  dryRun: boolean;
  decision: "proposed" | "decided";
  results: RetentionResult[];
}

interface Purger {
  /** Hitung baris yang terkena (dry-run), dengan WHERE yang sama dengan purge. */
  count(q: Queryable, cutoff: Date): Promise<number>;
  /** Satu kelompok (maks BATCH baris). Mengembalikan jumlah baris terkena; < BATCH berarti selesai. */
  batch(tx: Queryable, cutoff: Date): Promise<number>;
}

const num = async (q: Queryable, sql: string, v: unknown[]): Promise<number> => Number((await q.query<{ n: string }>(sql, v)).rows[0]!.n);
const affected = async (q: Queryable, sql: string, v: unknown[]): Promise<number> => (await q.query(sql, v)).rowCount ?? 0;

// Baris event_inbox yang masih dirujuk run alur atau change_outbox tidak boleh dihapus (FK); payload-nya tetap disamarkan.
const INBOX_DELETABLE = `state in ${DONE_INBOX} and received_at < $1
  and not exists (select 1 from runs r where r.store_id = e.store_id and r.event_id = e.id)
  and not exists (select 1 from change_outbox o where o.store_id = e.store_id and o.event_id = e.id)`;

const MESSAGE_TARGET = `m.status in ${TERMINAL_MESSAGE} and m.updated_at < $1
  and not exists (select 1 from message_events s where s.message_id = m.id and s.kind = 'stop_keyword')`;

const INACTIVE_PHONE = `i.kind = 'phone' and i.value_enc <> 'erased:v1' and c.erased_at is null
  and c.updated_at < $1 and i.created_at < $1
  and not exists (select 1 from orders o where o.contact_id = c.id and o.created_at >= $1)
  and not exists (select 1 from messages m where m.contact_id = c.id and m.created_at >= $1)
  and not exists (select 1 from consent_log l where l.identity_id = i.id and l.recorded_at >= $1)`;

const PURGERS: Record<Exclude<RetentionKind, "export_files">, Purger> = {
  webhook_payload: {
    count: (q, c) => num(q, `select count(*) as n from event_inbox where state in ${DONE_INBOX} and received_at < $1 and payload <> '${REDACTED_PAYLOAD}'::jsonb`, [c]),
    batch: (tx, c) =>
      affected(tx, `update event_inbox set payload = '${REDACTED_PAYLOAD}'::jsonb where id in (select id from event_inbox where state in ${DONE_INBOX} and received_at < $1 and payload <> '${REDACTED_PAYLOAD}'::jsonb limit ${BATCH})`, [c]),
  },
  inbox_rows: {
    count: (q, c) => num(q, `select count(*) as n from event_inbox e where ${INBOX_DELETABLE}`, [c]),
    batch: (tx, c) => affected(tx, `delete from event_inbox where id in (select e.id from event_inbox e where ${INBOX_DELETABLE} limit ${BATCH})`, [c]),
  },
  live_payload: {
    count: (q, c) => num(q, "select count(*) as n from change_outbox where committed_at < $1", [c]),
    batch: (tx, c) => affected(tx, `delete from change_outbox where id in (select id from change_outbox where committed_at < $1 limit ${BATCH})`, [c]),
  },
  message_history: {
    count: (q, c) => num(q, `select count(*) as n from messages m where ${MESSAGE_TARGET}`, [c]),
    async batch(tx, c) {
      const ids = (await tx.query<{ id: string }>(`select m.id from messages m where ${MESSAGE_TARGET} order by m.updated_at limit ${BATCH}`, [c])).rows.map((r) => r.id);
      if (ids.length === 0) return 0;
      await tx.query("select set_config('ng.retention_purge', 'on', true)");
      await tx.query("delete from message_attempts where message_id = any($1::uuid[])", [ids]);
      // Putus rujukan pesan -> bukti (CHECK mewajibkan bukti untuk status sampai/dibaca/dibalas), lalu hapus bukti, lalu pesan.
      await tx.query("update messages set evidence_event_id = null, status = 'accepted', block_code = null where id = any($1::uuid[])", [ids]);
      await tx.query("delete from message_events where message_id = any($1::uuid[])", [ids]);
      await tx.query("delete from messages where id = any($1::uuid[])", [ids]);
      await tx.query("select set_config('ng.retention_purge', 'off', true)");
      return ids.length;
    },
  },
  inactive_phone: {
    count: (q, c) => num(q, `select count(*) as n from identities i join contacts c on c.id = i.contact_id where ${INACTIVE_PHONE}`, [c]),
    batch: (tx, c) =>
      affected(tx, `update identities set value_enc = 'erased:v1', verified_at = null where id in (select i.id from identities i join contacts c on c.id = i.contact_id where ${INACTIVE_PHONE} limit ${BATCH})`, [c]),
  },
  audit_log: {
    count: (q, c) => num(q, "select count(*) as n from audit_log where at < $1 and entity not in ('privacy', 'retention')", [c]),
    async batch(tx, c) {
      await tx.query("select set_config('ng.retention_purge', 'on', true)");
      const n = await affected(tx, `delete from audit_log where id in (select id from audit_log where at < $1 and entity not in ('privacy', 'retention') limit ${BATCH})`, [c]);
      await tx.query("select set_config('ng.retention_purge', 'off', true)");
      return n;
    },
  },
  job_history: {
    count: (q, c) => num(q, "select count(*) as n from jobs where state in ('done', 'dead') and coalesce(finished_at, created_at) < $1", [c]),
    batch: (tx, c) => affected(tx, `delete from jobs where id in (select id from jobs where state in ('done', 'dead') and coalesce(finished_at, created_at) < $1 limit ${BATCH})`, [c]),
  },
  alert_history: {
    count: async (q, c) => (await num(q, "select count(*) as n from alert_events where at < $1", [c])) + (await num(q, "select count(*) as n from alert_state where state = 'resolved' and resolved_at < $1", [c])),
    async batch(tx, c) {
      const a = await affected(tx, `delete from alert_events where id in (select id from alert_events where at < $1 limit ${BATCH})`, [c]);
      const b = await affected(tx, `delete from alert_state where alert_key in (select alert_key from alert_state where state = 'resolved' and resolved_at < $1 limit ${BATCH})`, [c]);
      return Math.max(a, b);
    },
  },
};

/** Berkas ekspor di EXPORT_DIR lebih tua dari batas. Saat ini ekspor dialirkan dan tidak disimpan, jadi biasanya 0. */
export async function purgeExportFiles(dir: string | undefined, cutoff: Date, dryRun: boolean): Promise<number> {
  if (!dir) return 0;
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return 0;
  }
  let n = 0;
  for (const name of names) {
    const p = join(dir, name);
    const s = await stat(p).catch(() => null);
    if (!s || !s.isFile() || s.mtime >= cutoff) continue;
    if (!dryRun) await unlink(p).catch(() => undefined);
    n++;
  }
  return n;
}

async function runKind(pool: Pool, kind: RetentionKind, cutoff: Date, dryRun: boolean, exportDir: string | undefined): Promise<number> {
  if (kind === "export_files") return purgeExportFiles(exportDir, cutoff, dryRun);
  const p = PURGERS[kind];
  if (dryRun) return p.count(pool, cutoff);
  let total = 0;
  for (;;) {
    const n = await withTx((tx) => p.batch(tx, cutoff), pool);
    total += n;
    if (n < BATCH) return total;
  }
}

export interface RetentionOpts {
  now?: Date;
  dryRun?: boolean;
  actorId?: string | null;
  exportDir?: string;
  /** Hanya jenis ini (uji dan CLI). */
  only?: RetentionKind[];
}

/**
 * Satu putaran retensi di bawah kunci advisory (null bila putaran lain sedang berjalan). Tiap jenis berjalan di
 * transaksi sendiri; kegagalan satu jenis tidak menghentikan yang lain (error dilempar setelah semua dicoba).
 */
export async function runPgRetention(pool: Pool = getPool(), opts: RetentionOpts = {}): Promise<RetentionRun | null> {
  const now = opts.now ?? new Date();
  const dryRun = opts.dryRun ?? true;
  const lockClient = await pool.connect();
  try {
    const lock = await lockClient.query<{ ok: boolean }>("select pg_try_advisory_lock(hashtextextended($1, 0)) as ok", [RETENTION_LOCK]);
    if (!lock.rows[0]!.ok) return null;
    try {
      const policy = await loadRetentionPolicy(pool);
      const results: RetentionResult[] = [];
      const errors: string[] = [];
      for (const kind of opts.only ?? RETENTION_KINDS) {
        const days = policy.value[kind];
        const cutoff = cutoffFor(now, days);
        try {
          const count = await runKind(pool, kind, cutoff, dryRun, opts.exportDir ?? process.env.EXPORT_DIR);
          results.push({ kind, action: RETENTION_SPECS[kind].action, days, cutoff: cutoff.toISOString(), count });
          if (!dryRun && count > 0) await audit(pool, { action: "retention.purge", entity: "retention", entityId: kind, actorId: opts.actorId ?? null, after: { kind, action: RETENTION_SPECS[kind].action, days, cutoff: cutoff.toISOString(), count, decision: policy.decision } });
        } catch (e) {
          errors.push(`${kind}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      if (dryRun) await audit(pool, { action: "retention.dry_run", entity: "retention", entityId: "all", actorId: opts.actorId ?? null, after: { counts: Object.fromEntries(results.map((r) => [r.kind, r.count])), decision: policy.decision } });
      else await recordBeat(pool, "retention", { counts: Object.fromEntries(results.map((r) => [r.kind, r.count])) }, now);
      if (errors.length > 0) throw new Error(`Retensi gagal sebagian: ${errors.join("; ")}`.slice(0, 500));
      return { at: now, dryRun, decision: policy.decision, results };
    } finally {
      await lockClient.query("select pg_advisory_unlock(hashtextextended($1, 0))", [RETENTION_LOCK]);
    }
  } finally {
    lockClient.release();
  }
}

