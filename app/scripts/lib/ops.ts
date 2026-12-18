// Pemeriksaan operasi (P7): pemantauan worker/sumber (kini di src/server/ops/checks.ts, dipakai juga oleh alarm A2) dan
// sidik jari data untuk verifikasi pasca-restore. Hanya baca (select). Tidak ada rahasia, nomor telepon atau isi pesan.
import { createHash } from "node:crypto";
import { Client } from "pg";

export * from "../../src/server/ops/checks";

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
