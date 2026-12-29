// Rekonsiliasi dan backfill order Scalev lewat API baca (ScalevReadClient). Memakai applySnapshot yang sama
// dengan worker webhook, jadi tidak menggandakan omzet. Rekonsiliasi membuat satu job pascapembelian untuk order
// yang baru lunas dalam batas usia (lihat apply.ts); backfill tidak pernah. Setiap run dicatat di sync_runs.
import type { Pool } from "pg";
import { maybeOne, rows, withTxRetry, type Queryable } from "../db/tx";
import { resolveSecret } from "../secrets";
import { attributeOrderTx, BELUM_BACA_DETAIL, recordOrderTouch } from "../meta/attribution";
import { applySnapshot, type AlasanSelisih, type Origin } from "./apply";
import { mergeAttribution } from "./payload";
import { DetailUnavailableError, safeErrorMessage } from "./errors";
import type { ScalevReadClient } from "./read-client";
import { isComplete, type OrderSnapshot } from "./types";

export type SyncKind = "backfill" | "poll" | "reconcile" | "nightly" | "manual";

export interface ReconcileOptions {
  connectionId: string;
  kind: SyncKind;
  /** Awal rentang (updated_at). Bawaan: watermark run sukses terakhir dikurangi tumpang tindih. */
  from?: Date | null;
  to?: Date | null;
  /** Lanjutkan dari kursor run sebelumnya. */
  cursor?: string | null;
  pageSize?: number;
  maxPages?: number;
  /** Tumpang tindih saat memakai watermark (ms). Bawaan 10 menit. */
  overlapMs?: number;
  now?: () => Date;
  /** Timpa batas usia pascapembelian (jam); bawaan dari env RECONCILE_POSTPURCHASE_MAX_AGE_HOURS. */
  postpurchaseMaxAgeHours?: number;
}

export interface ReconcileCounts {
  baru: number;
  berubah: number;
  sama: number;
  /** Order baru atau berubah pada angka/status laporan: seharusnya sudah datang lewat webhook. */
  selisih: number;
  gagal: number;
  /** Order yang jejak atribusinya / kontaknya bertambah; bukan selisih. */
  atribusi: number;
  kontak: number;
  alasan: Partial<Record<AlasanSelisih, number>>;
  /** Maks MAX_RINCIAN order selisih, untuk dicek pemilik di Scalev. Hanya ID order, tanpa nama/nomor. */
  rincian: { order: string; alasan: AlasanSelisih }[];
}

const MAX_RINCIAN = 20;

export interface ReconcileResult {
  syncRunId: string;
  status: "succeeded" | "partial" | "failed";
  pages: number;
  examined: number;
  /** Order yang diambil detailnya dan diterapkan. */
  fetched: number;
  /** Order yang benar-benar berubah (dibuat atau diperbarui). */
  changed: number;
  created: number;
  /** Hitungan per order untuk laporan dan alarm; juga disimpan di sync_runs.result. */
  result: ReconcileCounts;
  errors: { order?: string; message: string }[];
  watermark: Date | null;
  cursor: string | null;
}

const DEFAULT_OVERLAP_MS = 10 * 60_000;

/** Backfill tidak memicu apa pun selain data order. Rekonsiliasi/poll: job pascapembelian hanya dalam batas usia. */
const originFor = (k: SyncKind): Origin => (k === "backfill" ? "backfill" : "reconcile");

export const KUNCI_BERSAMA =
  "Kunci API Scalev ini sudah dipakai koneksi toko lain. Order dari API Scalev tidak bisa dipisah per toko, jadi omzet akan terhitung dua kali. " +
  "Pakai kunci akun Scalev lain, atau matikan koneksi salah satu toko.";

const nilai = (ref: string | null): string | null => {
  try {
    return resolveSecret(ref);
  } catch {
    return null;
  }
};

/**
 * R-58: respons order Scalev tidak punya penyaring toko yang terbukti, jadi satu kunci hanya boleh melayani satu toko.
 * `lebihTuaDari` = id koneksi yang sedang menarik: hanya koneksi yang lebih dulu ada yang memblokirnya.
 */
export async function kunciDipakaiTokoLain(q: Queryable, storeUuid: string, ref: string | null, lebihTuaDari: string | null = null): Promise<boolean> {
  const lain = await rows<{ secret_ref: string }>(
    q,
    `select secret_ref from connections c where provider = 'scalev' and mode = 'live' and enabled and store_id <> $1 and secret_ref is not null
        and ($2::uuid is null or (c.created_at, c.id) < (select created_at, id from connections where id = $2::uuid))`,
    [storeUuid, lebihTuaDari],
  );
  const v = nilai(ref);
  return lain.some((l) => l.secret_ref === ref || (v !== null && nilai(l.secret_ref) === v));
}

export async function runScalevReconcile(pool: Pool, client: ScalevReadClient, opts: ReconcileOptions): Promise<ReconcileResult> {
  const now = opts.now ?? (() => new Date());
  const conn = await maybeOne<{ id: string; store_id: string; mode: string; secret_ref: string | null }>(
    pool, "select id::text, store_id::text, mode, secret_ref from connections where id = $1 and provider = 'scalev' and store_id is not null", [opts.connectionId]);
  if (!conn) throw new Error("Koneksi Scalev tidak ditemukan.");

  let from = opts.from ?? null;
  if (from === null && opts.cursor == null && opts.kind !== "backfill") {
    const last = await maybeOne<{ watermark: Date | null }>(
      pool,
      "select watermark from sync_runs where connection_id = $1 and status = 'succeeded' and watermark is not null order by started_at desc limit 1",
      [conn.id],
    );
    if (last?.watermark) from = new Date(last.watermark.getTime() - (opts.overlapMs ?? DEFAULT_OVERLAP_MS));
  }
  const pageSize = opts.pageSize ?? 100;
  const maxPages = opts.maxPages ?? 1000;
  const origin = originFor(opts.kind);

  const run = await maybeOne<{ id: string }>(
    pool,
    `insert into sync_runs (connection_id, kind, started_at, request_scope, cursor)
     values ($1, $2, $3, $4::jsonb, $5) returning id::text`,
    [conn.id, opts.kind, now(), JSON.stringify({ from: from?.toISOString() ?? null, to: opts.to?.toISOString() ?? null, page_size: pageSize }), opts.cursor ?? null],
  );
  const out: ReconcileResult = {
    syncRunId: run!.id, status: "succeeded", pages: 0, examined: 0, fetched: 0, changed: 0, created: 0, errors: [], watermark: null, cursor: opts.cursor ?? null,
    result: { baru: 0, berubah: 0, sama: 0, selisih: 0, gagal: 0, atribusi: 0, kontak: 0, alasan: {}, rincian: [] },
  };
  const seen = new Set<string>();

  const applyOne = async (externalId: string, hint: Date | null, listed: OrderSnapshot["attribution"] = null): Promise<void> => {
    seen.add(externalId);
    let snap: OrderSnapshot | null;
    try {
      snap = await client.getOrder(externalId);
    } catch (e) {
      out.errors.push({ order: externalId, message: safeErrorMessage(e) });
      return;
    }
    if (!snap) {
      out.errors.push({ order: externalId, message: "Order tidak ada di sumber." });
      return;
    }
    out.fetched++;
    if (!isComplete(snap)) {
      out.errors.push({ order: externalId, message: safeErrorMessage(new DetailUnavailableError("Detail order dari API belum lengkap.")) });
      return;
    }
    try {
      const r = await withTxRetry((tx) => applySnapshot(tx, {
        storeUuid: conn.store_id, snapshot: { ...snap, attribution: mergeAttribution(snap.attribution, listed) }, eventTime: snap.updatedAt ?? hint ?? now(), origin, eventId: null,
        now, postpurchaseMaxAgeHours: opts.postpurchaseMaxAgeHours,
      }), pool);
      if (r.changed) out.changed++;
      if (r.created) {
        out.created++;
        out.result.baru++;
      } else if (r.changed) out.result.berubah++;
      if (r.atribusi) out.result.atribusi++;
      if (r.kontak) out.result.kontak++;
      if (r.selisih) {
        out.result.selisih++;
        out.result.alasan[r.selisih] = (out.result.alasan[r.selisih] ?? 0) + 1;
        if (out.result.rincian.length < MAX_RINCIAN) out.result.rincian.push({ order: externalId, alasan: r.selisih });
      }
    } catch (e) {
      out.errors.push({ order: externalId, message: safeErrorMessage(e) });
    }
  };

  try {
    if (conn.mode === "live" && (await kunciDipakaiTokoLain(pool, conn.store_id, conn.secret_ref, conn.id))) throw new Error(KUNCI_BERSAMA);
    let cursor = opts.cursor ?? null;
    for (let page = 0; page < maxPages; page++) {
      const res = await client.listOrders({ updatedSince: from, updatedUntil: opts.to ?? null, cursor, limit: pageSize });
      out.pages++;
      out.examined += res.items.length;
      // Hanya order yang tidak ada atau lebih tua dari sumber yang diambil detailnya (hemat kuota API).
      // Malam: order lunas yang baru dikenal dari URL webhook dibaca detailnya (metadata.fbc hanya ada di sana).
      const existing = new Map(
        (await rows<{ external_id: string; last_event_at: Date | null; paid_at_missing: boolean; fee_missing: boolean; detail_belum: boolean }>(
          pool,
          `select external_id, last_event_at, paid_at_missing, (paid_at is not null and (payment_fee is null or scalev_fee is null)) as fee_missing,
                  (paid_at is not null and ${BELUM_BACA_DETAIL}) as detail_belum from orders o where store_id = $1 and external_id = any($2)`,
          [conn.store_id, res.items.map((i) => i.externalId)],
        )).map((r) => [r.external_id, r]),
      );
      for (const it of res.items) {
        if (!out.watermark || it.updatedAt > out.watermark) out.watermark = it.updatedAt;
        const cur = existing.get(it.externalId);
        const need = !cur || cur.last_event_at === null || cur.last_event_at.getTime() < it.updatedAt.getTime() || cur.paid_at_missing || cur.fee_missing || (opts.kind === "nightly" && cur.detail_belum);
        if (need) await applyOne(it.externalId, it.updatedAt, it.attribution);
        else seen.add(it.externalId);
      }
      cursor = res.nextCursor;
      out.cursor = cursor;
      await pool.query("update sync_runs set page_count = $2, row_count = $3, cursor = $4 where id = $1", [out.syncRunId, out.pages, out.fetched, cursor]);
      if (!cursor) break;
    }

    // Antrean rekonsiliasi: status lunas diketahui tetapi waktu bayar belum (paid_at_missing).
    const missing = await rows<{ external_id: string }>(
      pool, "select external_id from orders where store_id = $1 and paid_at_missing order by external_id limit 200", [conn.store_id]);
    for (const m of missing) await applyOne(m.external_id, null);
    // Harian: order lunas yang fee-nya masih kosong diperiksa ulang walau di luar jendela (fee bisa menyusul tanpa webhook).
    if (opts.kind === "nightly") {
      // shortcut: 200 terbaru per malam; naikkan bila order tanpa fee menumpuk lebih dari itu.
      const feeless = await rows<{ external_id: string }>(
        pool,
        "select external_id from orders where store_id = $1 and fee_expected and paid_at is not null and (payment_fee is null or scalev_fee is null) order by paid_at desc limit 200",
        [conn.store_id],
      );
      for (const m of feeless) if (!seen.has(m.external_id)) await applyOne(m.external_id, null);
    }
    await rematchTouches(pool, conn.store_id, now());
  } catch (e) {
    out.errors.push({ message: safeErrorMessage(e) });
    out.status = "failed";
  }

  out.result.gagal = out.errors.length;
  out.result.sama = Math.max(0, seen.size - out.result.baru - out.result.berubah - out.result.gagal);
  if (out.status !== "failed" && out.errors.length > 0) out.status = "partial";
  if (out.status !== "failed" && out.cursor) out.status = "partial"; // berhenti sebelum selesai (maxPages)
  await pool.query(
    "update sync_runs set finished_at = $2, status = $3, page_count = $4, row_count = $5, cursor = $6, watermark = $7, errors = $8::jsonb, result = $9::jsonb where id = $1",
    [out.syncRunId, now(), out.status, out.pages, out.fetched, out.cursor, out.status === "succeeded" ? out.watermark : null, JSON.stringify(out.errors.slice(0, 50)), JSON.stringify(out.result)],
  );
  if (out.status === "succeeded") await pool.query("update connections set last_success_at = $2, status = case when mode = 'live' then 'live' else status end where id = $1", [conn.id, now()]);
  return out;
}

/**
 * Order bisa datang sebelum iklannya tersinkron dari Meta: jejak yang belum cocok dicoba lagi, dan cocok-nama
 * dinaikkan bila ID-nya kini dikenal (30 hari). shortcut: semua jejak belum cocok ber-utm_content dicoba tiap
 * tarik ulang; batasi ke iklan yang baru tersinkron bila jumlahnya ribuan.
 */
async function rematchTouches(pool: Pool, storeUuid: string, now: Date): Promise<void> {
  const open = await rows<{ order_id: string; ordered_at: Date }>(
    pool,
    `select t.order_id::text, o.ordered_at from touches t join orders o on o.id = t.order_id
      where t.store_id = $1 and t.origin = 'scalev' and o.ordered_at > $2::timestamptz - interval '30 days'
        and ((t.match_status = 'unmatched' and t.utm ? 'utm_content')
          or ((t.match_status = 'unmatched' or t.match_by = 'name')
              and exists (select 1 from ads a where a.ad_ext in (t.utm->>'utm_content', t.utm->>'utm_id', t.utm->>'utm_term'))))`,
    [storeUuid, now],
  );
  for (const t of open) {
    await withTxRetry(async (tx) => {
      await tx.query("select 1 from orders where id = $1 for update", [t.order_id]);
      const r = await recordOrderTouch(tx, { storeId: storeUuid, orderId: t.order_id, orderedAt: t.ordered_at, attribution: null });
      if (r === "diperbarui") await attributeOrderTx(tx, storeUuid, t.order_id);
    }, pool);
  }
}
