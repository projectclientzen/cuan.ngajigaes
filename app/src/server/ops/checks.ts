// Pemeriksaan operasi (P7, dipakai juga oleh alarm A2): pemantauan worker dan sumber. Hanya baca (select).
// Tidak ada rahasia, nomor telepon atau isi pesan yang dibaca atau dicetak. Dipakai CLI (ops:check) dan worker (alarm).
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";
import { migrationStatus } from "../db/migration-status";

/** Klien atau pool: hanya `query` yang dipakai (Fase A2: pemeriksa yang sama dipakai CLI dan worker). */
export type QueryClient = Pick<Client, "query">;

export interface CheckThresholds {
  /** Umur maksimum pekerjaan antrean yang siap jalan (menit). */
  jobLagMin: number;
  /** Umur maksimum event inbox belum diterapkan (menit). */
  inboxLagMin: number;
  /** Pekerjaan 'running' yang terkunci lebih lama dari ini dianggap macet (menit). */
  stuckMin: number;
  /** Sinkron Meta lengkap terakhir lebih tua dari ini = terlambat (menit, PRD 18: 60). */
  metaStaleMin: number;
  /** Koneksi Scalev/WooWa tanpa keberhasilan lebih lama dari ini (menit). */
  sourceSilentMin: number;
  /** Pesan 'unknown' atau 'sending' lebih tua dari ini (menit). */
  messageStuckMin: number;
  /** Timer alur (token waiting) lewat jatuh tempo lebih dari ini (menit). */
  crmOverdueMin: number;
  /** Detak worker lebih tua dari ini = worker mati (menit). */
  heartbeatStaleMin: number;
  /** Worker yang wajib berdetak: "worker" (utama), "crm", "woowa". Kosong = tidak diperiksa (demo/test tanpa worker). */
  expectedWorkers: readonly ("worker" | "crm" | "woowa")[];
}

export const DEFAULT_THRESHOLDS: CheckThresholds = { jobLagMin: 10, inboxLagMin: 5, stuckMin: 15, metaStaleMin: 60, sourceSilentMin: 26 * 60, messageStuckMin: 30, crmOverdueMin: 10, heartbeatStaleMin: 3, expectedWorkers: [] };

/**
 * Antrean reconcile berisi pekerjaan latar yang bisa lama (tarik ulang 90 hari membaca semua halaman Scalev), dan yang
 * lain antre di belakangnya. Ambang macet dan tertundanya 6 jam; gagal dan mati tetap langsung dilaporkan.
 */
const RECONCILE_SLACK_MIN = 6 * 60;

export interface CheckItem {
  area: "scalev" | "meta" | "crm" | "woowa" | "umum";
  name: string;
  level: "ok" | "peringatan" | "alarm";
  detail: string;
}

const lvl = (bad: boolean, warn = false): CheckItem["level"] => (bad ? "alarm" : warn ? "peringatan" : "ok");

export async function runChecks(c: QueryClient, t: CheckThresholds = DEFAULT_THRESHOLDS, now = new Date()): Promise<CheckItem[]> {
  const out: CheckItem[] = [];
  const q = async <R extends Record<string, unknown>>(sql: string, args: unknown[] = []) => (await c.query<R>(sql, args)).rows;
  const nowIso = now.toISOString();

  // ----- skema: kode lebih baru dari database (aplikasi diam-diam memakai jalur lambat) -----
  try {
    const m = await migrationStatus(c);
    out.push({ area: "umum", name: "db.migrations_pending", level: lvl(m.pending > 0), detail: `tertunda ${m.pending}, terpasang ${m.latest_applied ?? "-"}, tersedia ${m.latest_available}` });
  } catch (e) {
    // Hanya folder yang tidak terbaca; galat database diteruskan (transaksi putaran alarm sudah batal).
    if ((e as { severity?: string }).severity) throw e;
    out.push({ area: "umum", name: "db.migrations_pending", level: "peringatan", detail: "berkas migrasi tidak terbaca; status tidak diketahui" });
  }

  // ----- antrean (Scalev: inbox/outbox/reconcile; CRM dan WooWa memakai jadwal sendiri, lihat bawah) -----
  const jobs = await q<{ queue: string; ready: string; oldest_min: string | null; running_stuck: string; dead: string; failed: string }>(
    `select queue,
            count(*) filter (where state = 'queued' and run_at <= $1::timestamptz)::text as ready,
            (extract(epoch from ($1::timestamptz - min(run_at) filter (where state = 'queued' and run_at <= $1::timestamptz))) / 60)::text as oldest_min,
            count(*) filter (where state = 'running' and locked_at < $1::timestamptz - make_interval(mins => case when queue = 'reconcile' then $3::int else $2::int end))::text as running_stuck,
            count(*) filter (where state = 'dead')::text as dead,
            count(*) filter (where state = 'failed')::text as failed
       from jobs group by queue order by queue`,
    [nowIso, t.stuckMin, Math.max(t.stuckMin, RECONCILE_SLACK_MIN)],
  );
  if (jobs.length === 0) out.push({ area: "umum", name: "antrean jobs", level: "ok", detail: "tidak ada pekerjaan" });
  for (const j of jobs) {
    const lag = j.oldest_min === null ? 0 : Number(j.oldest_min);
    const maxLag = j.queue === "reconcile" ? Math.max(t.jobLagMin, RECONCILE_SLACK_MIN) : t.jobLagMin;
    out.push({ area: "scalev", name: `jobs.${j.queue}`, level: lvl(lag > maxLag || Number(j.running_stuck) > 0 || Number(j.dead) > 0, Number(j.failed) > 0), detail: `siap ${j.ready}, tertua ${Math.round(lag)} mnt, macet ${j.running_stuck}, gagal ${j.failed}, mati ${j.dead}` });
  }

  // ----- inbox webhook (Scalev, WooWa) -----
  const inbox = await q<{ source: string; pending: string; oldest_min: string | null; failed: string; quarantined: string; bad_sig: string }>(
    `select source,
            count(*) filter (where state in ('received','processing'))::text as pending,
            (extract(epoch from ($1::timestamptz - min(received_at) filter (where state in ('received','processing')))) / 60)::text as oldest_min,
            count(*) filter (where state = 'failed')::text as failed,
            count(*) filter (where state = 'quarantined')::text as quarantined,
            count(*) filter (where not signature_valid)::text as bad_sig
       from event_inbox group by source order by source`,
    [nowIso],
  );
  for (const i of inbox) {
    const lag = i.oldest_min === null ? 0 : Number(i.oldest_min);
    const area = i.source === "woowa" ? "woowa" : i.source === "meta" ? "meta" : "scalev";
    out.push({ area, name: `inbox.${i.source}`, level: lvl(lag > t.inboxLagMin || Number(i.failed) > 0, Number(i.quarantined) > 0 || Number(i.bad_sig) > 0), detail: `belum diterapkan ${i.pending} (tertua ${Math.round(lag)} mnt), gagal ${i.failed}, karantina ${i.quarantined}, tanda tangan salah ${i.bad_sig}` });
  }

  // ----- koneksi dan sinkron -----
  const conns = await q<{ provider: string; mode: string; status: string; silent_min: string | null }>(
    `select provider, mode, status, (extract(epoch from ($1::timestamptz - max(last_success_at))) / 60)::text as silent_min
       from connections c where coalesce(to_jsonb(c)->>'enabled', 'true') = 'true' group by provider, mode, status order by provider`,
    [nowIso],
  );
  for (const k of conns) {
    const silent = k.silent_min === null ? null : Number(k.silent_min);
    const bad = k.status === "error" || (k.mode === "live" && (silent === null || silent > t.sourceSilentMin));
    out.push({ area: k.provider as CheckItem["area"], name: `koneksi.${k.provider}`, level: lvl(bad, k.status === "stale" || k.status === "pending_validation"), detail: `mode ${k.mode}, status ${k.status}, keberhasilan terakhir ${silent === null ? "belum ada" : Math.round(silent) + " mnt lalu"}${k.mode === "simulation" ? " (simulasi, bukan sumber nyata)" : ""}` });
  }
  // Rekonsiliasi harian: order yang baru muncul di sini berarti webhook-nya kemungkinan hilang.
  // Kolom baru dibaca lewat to_jsonb: pemeriksa ini juga harus jalan saat migrasi masih tertunda.
  const nightly = await q<{ code: string; status: string; selisih: string | null; alasan: Record<string, number> | null }>(
    `select distinct on (c.id) lower(s.code) as code, r.status, to_jsonb(r)->'result'->>'selisih' as selisih, to_jsonb(r)->'result'->'alasan' as alasan
       from sync_runs r join connections c on c.id = r.connection_id join stores s on s.id = c.store_id
      where r.kind = 'nightly' and r.finished_at is not null and c.provider = 'scalev' and c.mode = 'live' and coalesce(to_jsonb(c)->>'enabled', 'true') = 'true'
      order by c.id, r.started_at desc`,
  );
  for (const n of nightly) {
    const selisih = Number(n.selisih ?? 0);
    const alasan = Object.entries(n.alasan ?? {}).map(([k, v]) => `${k} ${v}`).join(", ");
    out.push({ area: "scalev", name: `rekonsiliasi.${n.code}`, level: lvl(n.status === "failed" || selisih > 0, n.status === "partial"), detail: `run harian terakhir ${n.status}, selisih ${selisih} order${alasan ? ` (${alasan})` : ""}${selisih > 0 ? " (webhook mungkin hilang; periksa Scalev)" : ""}` });
  }
  const meta = await q<{ account_ext: string; status: string; stale_min: string | null; last_attempt_status: string | null; last_period_status: string | null }>(
    `select account_ext, status, (extract(epoch from ($1::timestamptz - last_complete_at)) / 60)::text as stale_min, last_attempt_status, last_period_status from ad_accounts where enabled`,
    [nowIso],
  );
  for (const a of meta) {
    const stale = a.stale_min === null ? null : Number(a.stale_min);
    out.push({ area: "meta", name: `ad_accounts.${a.account_ext.slice(-4)}`, level: lvl(a.status === "access_error" || a.last_attempt_status === "failed" || stale === null || stale > t.metaStaleMin, a.last_attempt_status === "partial" || a.last_period_status === "failed"), detail: `status ${a.status}, laporan lengkap terakhir ${stale === null ? "belum ada" : Math.round(stale) + " mnt lalu"} (batas ${t.metaStaleMin}), percobaan ${a.last_attempt_status ?? "-"}, rentang ${a.last_period_status ?? "-"}` });
  }
  const runs = await q<{ failed_24h: string; partial_24h: string }>(
    `select count(*) filter (where status = 'failed')::text as failed_24h, count(*) filter (where status = 'partial')::text as partial_24h
       from sync_runs where started_at > $1::timestamptz - interval '24 hours'`,
    [nowIso],
  );
  out.push({ area: "meta", name: "sync_runs 24 jam", level: lvl(false, Number(runs[0]!.failed_24h) > 0 || Number(runs[0]!.partial_24h) > 0), detail: `gagal ${runs[0]!.failed_24h}, parsial ${runs[0]!.partial_24h}` });

  // ----- CRM -----
  const crm = await q<{ overdue: string; oldest_min: string | null; failed: string; held: string }>(
    `select count(*) filter (where state = 'waiting' and wait_kind = 'timer' and resume_at < $1::timestamptz - make_interval(mins => $2))::text as overdue,
            (extract(epoch from ($1::timestamptz - min(resume_at) filter (where state = 'waiting' and wait_kind = 'timer' and resume_at < $1::timestamptz))) / 60)::text as oldest_min,
            count(*) filter (where state = 'failed')::text as failed,
            count(*) filter (where state = 'held')::text as held
       from flow_tokens`,
    [nowIso, t.crmOverdueMin],
  );
  out.push({ area: "crm", name: "flow_tokens", level: lvl(Number(crm[0]!.overdue) > 0 || Number(crm[0]!.failed) > 0, Number(crm[0]!.held) > 0), detail: `timer lewat jatuh tempo ${crm[0]!.overdue} (tertua ${Math.round(Number(crm[0]!.oldest_min ?? 0))} mnt), gagal ${crm[0]!.failed}, ditahan ${crm[0]!.held}` });

  // ----- WooWa / pesan -----
  const msg = await q<{ status: string; n: string; oldest_min: string | null }>(
    `select status, count(*)::text as n, (extract(epoch from ($1::timestamptz - min(coalesce(claimed_at, not_before)))) / 60)::text as oldest_min
       from messages where status in ('queued','sending','unknown') group by status`,
    [nowIso],
  );
  for (const s of ["queued", "sending", "unknown"]) {
    const m = msg.find((x) => x.status === s);
    const age = Number(m?.oldest_min ?? 0);
    out.push({ area: "woowa", name: `messages.${s}`, level: lvl(s !== "queued" && Number(m?.n ?? 0) > 0 && age > t.messageStuckMin, s === "unknown" && Number(m?.n ?? 0) > 0), detail: `${m?.n ?? 0} pesan, tertua ${Math.round(age)} mnt` });
  }
  const halted = await q<{ n: string }>("select count(*)::text as n from woowa_sender where halted");
  out.push({ area: "woowa", name: "henti darurat", level: lvl(false, Number(halted[0]!.n) > 0), detail: Number(halted[0]!.n) > 0 ? `${halted[0]!.n} toko dalam henti darurat (pengiriman tertutup)` : "tidak aktif" });

  // ----- detak worker (worker mati tidak bisa melapor sendiri) -----
  if (t.expectedWorkers.length > 0) {
    const beats = await q<{ worker: string; age_min: string }>("select worker, (extract(epoch from ($1::timestamptz - beat_at)) / 60)::text as age_min from ops_heartbeats", [nowIso]);
    for (const w of t.expectedWorkers) {
      const b = beats.find((x) => x.worker === w);
      const age = b ? Number(b.age_min) : null;
      out.push({
        area: w === "crm" ? "crm" : w === "woowa" ? "woowa" : "umum",
        name: `worker.${w}`,
        level: lvl(age !== null && age > t.heartbeatStaleMin, age === null),
        detail: age === null ? "belum pernah berdetak (worker belum dijalankan?)" : `detak terakhir ${Math.round(age)} mnt lalu (batas ${t.heartbeatStaleMin})`,
      });
    }
  }
  return out;
}

/** Backup terakhir (`*.dump.age`) di direktori backup lokal; null bila tidak ada. Tidak membaca isi berkas. */
export function newestBackup(dir: string): Date | null {
  let newest: number | null = null;
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".dump.age")) continue;
    const m = statSync(join(dir, f)).mtimeMs;
    if (newest === null || m > newest) newest = m;
  }
  return newest === null ? null : new Date(newest);
}

/**
 * Pemeriksaan umur backup (PRD 18: kehilangan data maksimal 24 jam). `dir` = OPS_BACKUP_DIR. Tanpa direktori: peringatan
 * bahwa pemeriksaan belum dikonfigurasi, bukan alarm palsu. Direktori ada tetapi kosong atau terlalu tua: alarm.
 */
export function checkBackup(dir: string | null, maxAgeHours: number, now = new Date()): CheckItem {
  if (!dir) return { area: "umum", name: "backup", level: "peringatan", detail: "lokasi backup belum dikonfigurasi (OPS_BACKUP_DIR); umur backup tidak diperiksa" };
  let newest: Date | null;
  try {
    newest = newestBackup(dir);
  } catch (e) {
    // Hanya kode galat (pesan asli memuat path). Uid membantu mencocokkan kepemilikan volume saat soal izin.
    const code = (e as NodeJS.ErrnoException).code ?? "tanpa kode";
    const uid = code === "EACCES" || code === "EPERM" ? `, uid proses ${process.getuid?.() ?? "?"}` : "";
    return { area: "umum", name: "backup", level: "alarm", detail: `direktori backup tidak dapat dibaca (${code}${uid})` };
  }
  if (!newest) return { area: "umum", name: "backup", level: "alarm", detail: "tidak ada berkas backup (*.dump.age) di direktori backup" };
  const ageH = (now.getTime() - newest.getTime()) / 3_600_000;
  return { area: "umum", name: "backup", level: lvl(ageH > maxAgeHours), detail: `backup terakhir ${Math.round(ageH * 10) / 10} jam lalu (batas ${maxAgeHours} jam)` };
}


const nenv = (env: Record<string, string | undefined>, k: string, d: number): number => (env[k] ? Number(env[k]) : d);

/** Ambang dari variabel OPS_* (lihat OPERASI.md). `live` menjadikan semua worker wajib berdetak kecuali OPS_EXPECTED_WORKERS diisi. */
export function thresholdsFromEnv(env: Record<string, string | undefined> = process.env, live = env.APP_MODE === "live"): CheckThresholds {
  const d = DEFAULT_THRESHOLDS;
  const listed = (env.OPS_EXPECTED_WORKERS ?? (live ? "worker,crm,woowa" : "")).split(",").map((w) => w.trim());
  return {
    jobLagMin: nenv(env, "OPS_JOB_LAG_MIN", d.jobLagMin),
    inboxLagMin: nenv(env, "OPS_INBOX_LAG_MIN", d.inboxLagMin),
    stuckMin: nenv(env, "OPS_STUCK_MIN", d.stuckMin),
    metaStaleMin: nenv(env, "OPS_META_STALE_MIN", d.metaStaleMin),
    sourceSilentMin: nenv(env, "OPS_SOURCE_SILENT_MIN", d.sourceSilentMin),
    messageStuckMin: nenv(env, "OPS_MESSAGE_STUCK_MIN", d.messageStuckMin),
    crmOverdueMin: nenv(env, "OPS_CRM_OVERDUE_MIN", d.crmOverdueMin),
    heartbeatStaleMin: nenv(env, "OPS_HEARTBEAT_STALE_MIN", d.heartbeatStaleMin),
    expectedWorkers: listed.filter((w): w is "worker" | "crm" | "woowa" => w === "worker" || w === "crm" || w === "woowa"),
  };
}
