// Pemeriksaan operasi (P7): pemantauan worker/sumber dan sidik jari data untuk verifikasi pasca-restore.
// Hanya baca (select). Tidak ada rahasia, nomor telepon atau isi pesan yang dibaca atau dicetak.
import { createHash } from "node:crypto";
import { Client } from "pg";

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
}

export const DEFAULT_THRESHOLDS: CheckThresholds = { jobLagMin: 10, inboxLagMin: 5, stuckMin: 15, metaStaleMin: 60, sourceSilentMin: 24 * 60, messageStuckMin: 30, crmOverdueMin: 10 };

export interface CheckItem {
  area: "scalev" | "meta" | "crm" | "woowa" | "umum";
  name: string;
  level: "ok" | "peringatan" | "alarm";
  detail: string;
}

const lvl = (bad: boolean, warn = false): CheckItem["level"] => (bad ? "alarm" : warn ? "peringatan" : "ok");

export async function runChecks(c: Client, t: CheckThresholds = DEFAULT_THRESHOLDS, now = new Date()): Promise<CheckItem[]> {
  const out: CheckItem[] = [];
  const q = async <R extends Record<string, unknown>>(sql: string, args: unknown[] = []) => (await c.query<R>(sql, args)).rows;
  const nowIso = now.toISOString();

  // ----- antrean (Scalev: inbox/outbox/reconcile; CRM dan WooWa memakai jadwal sendiri, lihat bawah) -----
  const jobs = await q<{ queue: string; ready: string; oldest_min: string | null; running_stuck: string; dead: string; failed: string }>(
    `select queue,
            count(*) filter (where state = 'queued' and run_at <= $1::timestamptz)::text as ready,
            (extract(epoch from ($1::timestamptz - min(run_at) filter (where state = 'queued' and run_at <= $1::timestamptz))) / 60)::text as oldest_min,
            count(*) filter (where state = 'running' and locked_at < $1::timestamptz - make_interval(mins => $2))::text as running_stuck,
            count(*) filter (where state = 'dead')::text as dead,
            count(*) filter (where state = 'failed')::text as failed
       from jobs group by queue order by queue`,
    [nowIso, t.stuckMin],
  );
  if (jobs.length === 0) out.push({ area: "umum", name: "antrean jobs", level: "ok", detail: "tidak ada pekerjaan" });
  for (const j of jobs) {
    const lag = j.oldest_min === null ? 0 : Number(j.oldest_min);
    out.push({ area: "scalev", name: `jobs.${j.queue}`, level: lvl(lag > t.jobLagMin || Number(j.running_stuck) > 0 || Number(j.dead) > 0, Number(j.failed) > 0), detail: `siap ${j.ready}, tertua ${Math.round(lag)} mnt, macet ${j.running_stuck}, gagal ${j.failed}, mati ${j.dead}` });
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
       from connections group by provider, mode, status order by provider`,
    [nowIso],
  );
  for (const k of conns) {
    const silent = k.silent_min === null ? null : Number(k.silent_min);
    const bad = k.status === "error" || (k.mode === "live" && (silent === null || silent > t.sourceSilentMin));
    out.push({ area: k.provider as CheckItem["area"], name: `koneksi.${k.provider}`, level: lvl(bad, k.status === "stale" || k.status === "pending_validation"), detail: `mode ${k.mode}, status ${k.status}, keberhasilan terakhir ${silent === null ? "belum ada" : Math.round(silent) + " mnt lalu"}${k.mode === "simulation" ? " (simulasi, bukan sumber nyata)" : ""}` });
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
  return out;
}

// ---------------------------------------------------------------------------------------------
// Sidik jari data untuk verifikasi pasca-restore
// ---------------------------------------------------------------------------------------------

const sha = (v: string) => createHash("sha256").update(v).digest("hex").slice(0, 16);

export interface Snapshot {
  takenAt: string;
  database: string;
  stores: Record<string, StoreSnapshot>;
}
export interface StoreSnapshot {
  /** Pembayaran: order lunas, omzet, jumlah pembayaran lunas, refund terkonfirmasi. */
  payments: { paidOrders: number; paidRevenue: string; paymentRows: number; paymentSum: string; refundsConfirmed: number; refundSum: string; paidWithoutPaidAt: number };
  /** Opt-out: identitas dengan izin pemasaran terakhir "revoked" dan sidik jari daftar ID-nya. */
  optOut: { revokedIdentities: number; revokedDigest: string; blockedDestinations: number; blockedDigest: string };
  /** Pesan: jumlah per status dan sidik jari ID pesan yang sudah keluar (accepted dan sesudahnya). */
  messages: { byStatus: Record<string, number>; sentCount: number; sentDigest: string; events: number };
  /** Aturan pengiriman yang harus tetap benar setelah restore. */
  invariants: { queuedToRevoked: number; sendingStale: number; senderHalted: boolean };
  /** Penanda pertumbuhan: revisi outbox tertinggi dan jumlah audit. */
  progress: { outboxRevision: string; auditRows: number; adDecisions: number; adSpend: string };
}

export async function takeSnapshot(c: Client, database: string): Promise<Snapshot> {
  const stores = (await c.query<{ id: string; code: string }>("select id, code from stores order by code")).rows;
  const snap: Snapshot = { takenAt: new Date().toISOString(), database, stores: {} };
  for (const s of stores) {
    const one = async <R extends Record<string, unknown>>(sql: string): Promise<R> => (await c.query<R>(sql, [s.id])).rows[0]!;
    const pay = await one<{ paid: string; rev: string; pr: string; ps: string; rf: string; rfs: string; nopa: string }>(
      `select (select count(*) from orders where store_id = $1 and paid_at is not null)::text as paid,
              (select coalesce(sum(goods_net), 0) from orders where store_id = $1 and paid_at is not null)::text as rev,
              (select count(*) from payments where store_id = $1 and status in ('paid','settled'))::text as pr,
              (select coalesce(sum(amount), 0) from payments where store_id = $1 and status in ('paid','settled'))::text as ps,
              (select count(*) from refunds where store_id = $1 and status = 'confirmed')::text as rf,
              (select coalesce(sum(amount), 0) from refunds where store_id = $1 and status = 'confirmed')::text as rfs,
              (select count(*) from orders where store_id = $1 and payment_status in ('paid','settled') and paid_at is null)::text as nopa`,
    );
    const revoked = (
      await c.query<{ id: string }>(
        `select i.id::text from identities i join contacts k on k.id = i.contact_id
          where k.store_id = $1 and coalesce((select cl.status = 'revoked' from consent_log cl where cl.identity_id = i.id and cl.purpose = 'marketing' order by cl.recorded_at desc, cl.id desc limit 1), false)
          order by i.id`,
        [s.id],
      )
    ).rows.map((r) => r.id);
    const blocked = (await c.query<{ dest_key: string }>("select dest_key from message_blocks where store_id = $1 order by dest_key", [s.id])).rows.map((r) => r.dest_key);
    const byStatus: Record<string, number> = {};
    for (const r of (await c.query<{ status: string; n: string }>("select status, count(*)::text as n from messages where store_id = $1 group by status order by status", [s.id])).rows) byStatus[r.status] = Number(r.n);
    const sent = (await c.query<{ id: string }>("select id::text from messages where store_id = $1 and status in ('accepted','delivered','read','replied','unknown') order by id", [s.id])).rows.map((r) => r.id);
    const events = Number((await one<{ n: string }>("select count(*)::text as n from message_events where store_id = $1")).n);
    const inv = await one<{ q: string; st: string; h: boolean }>(
      `select (select count(*) from messages m where m.store_id = $1 and m.status = 'queued' and exists (
                 select 1 from identities i where i.contact_id = m.contact_id and coalesce((select cl.status = 'revoked' from consent_log cl where cl.identity_id = i.id and cl.purpose = 'marketing' order by cl.recorded_at desc, cl.id desc limit 1), false)
                 ) and m.purpose in ('upsell','cross_sell','promo'))::text as q,
              (select count(*) from messages where store_id = $1 and status = 'sending')::text as st,
              coalesce((select halted from woowa_sender where store_id = $1), false) as h`,
    );
    const prog = await one<{ rev: string; au: string; ad: string; sp: string }>(
      `select (select coalesce(max(revision), 0) from change_outbox where store_id = $1)::text as rev,
              (select count(*) from audit_log where store_id = $1)::text as au,
              (select count(*) from ad_decisions where store_id = $1)::text as ad,
              (select coalesce(sum(spend), 0) from ad_insights where ad_id in (select id from ads))::text as sp`,
    );
    snap.stores[s.code] = {
      payments: { paidOrders: Number(pay.paid), paidRevenue: pay.rev, paymentRows: Number(pay.pr), paymentSum: pay.ps, refundsConfirmed: Number(pay.rf), refundSum: pay.rfs, paidWithoutPaidAt: Number(pay.nopa) },
      optOut: { revokedIdentities: revoked.length, revokedDigest: sha(revoked.join(",")), blockedDestinations: blocked.length, blockedDigest: sha(blocked.join(",")) },
      messages: { byStatus, sentCount: sent.length, sentDigest: sha(sent.join(",")), events },
      invariants: { queuedToRevoked: Number(inv.q), sendingStale: Number(inv.st), senderHalted: inv.h },
      progress: { outboxRevision: prog.rev, auditRows: Number(prog.au), adDecisions: Number(prog.ad), adSpend: prog.sp },
    };
  }
  return snap;
}

export interface Diff {
  path: string;
  before: unknown;
  after: unknown;
}

/** Bandingkan dua snapshot. Bidang `senderHalted` boleh berbeda (restore menutup pengiriman); selebihnya harus identik. */
export function compareSnapshots(before: Snapshot, after: Snapshot): Diff[] {
  const diffs: Diff[] = [];
  const walk = (a: unknown, b: unknown, path: string) => {
    if (path.endsWith("senderHalted")) return;
    if (a && b && typeof a === "object" && typeof b === "object") {
      for (const k of new Set([...Object.keys(a as object), ...Object.keys(b as object)])) walk((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}.${k}`);
    } else if (a !== b) diffs.push({ path, before: a, after: b });
  };
  walk(before.stores, after.stores, "stores");
  return diffs;
}

/** Aturan yang harus benar pada hasil restore, terlepas dari snapshot lama. */
export function restoreRuleViolations(s: Snapshot): string[] {
  const v: string[] = [];
  for (const [code, st] of Object.entries(s.stores)) {
    if (st.payments.paidWithoutPaidAt > 0) v.push(`${code}: ${st.payments.paidWithoutPaidAt} order berstatus bayar tanpa paid_at (butuh rekonsiliasi Scalev sebelum laporan dipakai)`);
    if (st.invariants.queuedToRevoked > 0) v.push(`${code}: ${st.invariants.queuedToRevoked} pesan promosi antre untuk kontak yang opt-out`);
    if (st.invariants.sendingStale > 0) v.push(`${code}: ${st.invariants.sendingStale} pesan berstatus sending; status penyedia tidak diketahui, periksa sebelum membuka pengiriman`);
    if (!st.invariants.senderHalted) v.push(`${code}: pengiriman belum ditutup (woowa_sender.halted=false); tutup lebih dulu`);
  }
  return v;
}
