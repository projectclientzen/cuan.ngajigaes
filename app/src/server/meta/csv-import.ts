// Impor CSV cadangan saat API Meta bermasalah (H08, U24). Dua langkah: ajukan (validasi + simpan sumber menunggu
// persetujuan), lalu pemilik menyetujui (terbit atomik dengan sumber csv_recovery). Setelah API pulih, sinkron
// biasa menimpa baris yang sama menurut kunci (iklan, tanggal): total tidak pernah dijumlahkan dua kali.
import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { parseAdsCsv } from "@/domain/csv-ads";
import { localDate, type IsoDay } from "@/domain/meta";
import { appendOutbox } from "../db/outbox";
import { maybeOne, rows, withTx } from "../db/tx";

export type ImportOutcome =
  | { ok: true; sourceId: string; rows: number; range: { from: IsoDay; to: IsoDay }; replay: boolean }
  | { ok: false; code: "INVALID_CSV" | "UNKNOWN_ADS" | "OUT_OF_SCOPE" | "ACCOUNT_NOT_FOUND" | "ALREADY_IMPORTED"; errors: string[] };

interface AccountInfo {
  id: string;
  currency: string;
  timezone_name: string;
  connection_id: string;
}

async function accountOf(pool: Pool, accountId: string, storeUuid: string): Promise<AccountInfo | null> {
  return maybeOne<AccountInfo>(
    pool,
    `select a.id::text, a.currency, a.timezone_name, a.connection_id::text from ad_accounts a
      where a.id = $1 and exists (select 1 from ad_store_links l where l.account_id = a.id and l.store_id = $2)`,
    [accountId, storeUuid],
  );
}

/**
 * Langkah 1: validasi berkas dan simpan sebagai sumber `pending_approval` berikut barisnya di staging.
 * Belum mengubah angka laporan. Berkas yang sama (SHA-256) tidak dapat diajukan dua kali.
 */
export async function requestCsvImport(
  pool: Pool,
  input: { storeUuid: string; accountId: string; csv: string; reason: string; fileName: string; requestedBy: string | null; now: Date },
): Promise<ImportOutcome> {
  const acc = await accountOf(pool, input.accountId, input.storeUuid);
  if (!acc) return { ok: false, code: "ACCOUNT_NOT_FOUND", errors: ["Akun iklan tidak ditemukan pada toko ini."] };
  const parsed = parseAdsCsv(input.csv, acc.currency);
  if (parsed.errors.length || !parsed.range) return { ok: false, code: "INVALID_CSV", errors: parsed.errors.slice(0, 20) };
  const today = localDate(acc.timezone_name, input.now);
  if (parsed.range.to > today) return { ok: false, code: "OUT_OF_SCOPE", errors: ["Berkas memuat tanggal setelah hari ini menurut zona akun."] };

  // Iklan harus sudah dikenal (dibuat sinkron API). CSV tidak membawa induk; nama tidak dipakai untuk mencocokkan.
  const exts = [...new Set(parsed.rows.map((r) => r.adExt))];
  const known = new Set((await rows<{ ad_ext: string }>(pool, "select ad_ext from ads where account_id = $1 and ad_ext = any($2)", [acc.id, exts])).map((r) => r.ad_ext));
  const unknown = exts.filter((e) => !known.has(e));
  if (unknown.length) return { ok: false, code: "UNKNOWN_ADS", errors: [`${unknown.length} ID iklan belum dikenal akun ini: ${unknown.slice(0, 5).join(", ")}`] };

  const sha = createHash("sha256").update(input.csv).digest("hex");
  const dup = await maybeOne<{ id: string; status: string }>(pool, "select id::text, status from ad_sources where account_id = $1 and file_sha256 = $2 and status <> 'rejected'", [acc.id, sha]);
  if (dup) return { ok: true, sourceId: dup.id, rows: parsed.rows.length, range: parsed.range, replay: true };

  const src = await withTx(async (tx) => {
    const s = await maybeOne<{ id: string }>(
      tx,
      `insert into ad_sources (account_id, source_kind, starts_on, ends_on, reason, evidence_ref, file_sha256, row_count, requested_by)
       values ($1, 'csv_recovery', $2, $3, $4, $5, $6, $7, $8) returning id::text`,
      [acc.id, parsed.range!.from, parsed.range!.to, input.reason.trim(), `${input.fileName.slice(0, 80)}#sha256:${sha}`, sha, parsed.rows.length, input.requestedBy],
    );
    // Baris disimpan menunggu keputusan; tabel staging dimiliki jendela, jadi buat jendela 'partial' berstatus csv_recovery.
    const run = await maybeOne<{ id: string }>(
      tx,
      "insert into sync_runs (connection_id, kind, started_at, request_scope, status, finished_at) values ($1, 'manual', $2, $3::jsonb, 'partial', $2) returning id::text",
      [acc.connection_id, input.now, JSON.stringify({ source: "csv_recovery", pending_approval: true, sha256: sha })],
    );
    const w = await maybeOne<{ id: string }>(
      tx,
      `insert into ad_sync_windows (account_id, source_run_id, report_kind, starts_on, ends_on, params_hash, source_kind, status, fetch_started_at, completed_at, row_count)
       values ($1, $2, 'reconciliation', $3, $4, $5, 'csv_recovery', 'partial', $6, $6, $7) returning id::text`,
      [acc.id, run!.id, parsed.range!.from, parsed.range!.to, sha, input.now, parsed.rows.length],
    );
    await tx.query("update ad_sources set window_id = $2 where id = $1", [s!.id, w!.id]);
    await tx.query(
      `insert into ad_insight_staging (window_id, page_no, campaign_ext, campaign_name, adset_ext, adset_name, ad_ext, ad_name, report_date, spend, impressions, link_clicks, currency)
       select $1, 1, c.campaign_ext, c.name, st.adset_ext, st.name, a.ad_ext, a.name, d.report_date, d.spend, d.impressions, d.link_clicks, $2
         from unnest($3::text[], $4::date[], $5::numeric[], $6::bigint[], $7::bigint[]) as d(ad_ext, report_date, spend, impressions, link_clicks)
         join ads a on a.account_id = $8 and a.ad_ext = d.ad_ext
         join ad_sets st on st.id = a.adset_id
         join ad_campaigns c on c.id = st.campaign_id`,
      [w!.id, acc.currency, parsed.rows.map((r) => r.adExt), parsed.rows.map((r) => r.date), parsed.rows.map((r) => r.spend), parsed.rows.map((r) => r.impressions), parsed.rows.map((r) => r.linkClicks), acc.id],
    );
    return s!.id;
  }, pool);
  return { ok: true, sourceId: src, rows: parsed.rows.length, range: parsed.range, replay: false };
}

export type ApproveOutcome = { ok: true; rows: number; replay: boolean } | { ok: false; code: "NOT_FOUND" | "NOT_PENDING" | "SAME_USER"; message: string };

/**
 * Langkah 2: pemilik menyetujui. Baris diterbitkan atomik dengan source_kind csv_recovery, kunci (iklan, tanggal)
 * sama dengan sumber API sehingga total tidak berlipat. Pemohon tidak boleh menyetujui berkasnya sendiri.
 */
export async function approveCsvImport(pool: Pool, input: { storeUuid: string; sourceId: string; approverId: string; now: Date }): Promise<ApproveOutcome> {
  return withTx(async (tx) => {
    const s = await maybeOne<{ id: string; status: string; account_id: string; window_id: string; requested_by: string | null; starts_on: string; ends_on: string; row_count: number }>(
      tx,
      `select s.id::text, s.status, s.account_id::text, s.window_id::text, s.requested_by::text,
              to_char(s.starts_on, 'YYYY-MM-DD') as starts_on, to_char(s.ends_on, 'YYYY-MM-DD') as ends_on, s.row_count
         from ad_sources s
        where s.id = $1 and s.source_kind = 'csv_recovery'
          and exists (select 1 from ad_store_links l where l.account_id = s.account_id and l.store_id = $2)
          for update`,
      [input.sourceId, input.storeUuid],
    );
    if (!s) return { ok: false, code: "NOT_FOUND", message: "Sumber impor tidak ditemukan." } as const;
    if (s.status === "active") return { ok: true, rows: s.row_count, replay: true } as const;
    if (s.status !== "pending_approval") return { ok: false, code: "NOT_PENDING", message: `Sumber berstatus ${s.status}.` } as const;
    if (s.requested_by && s.requested_by === input.approverId) return { ok: false, code: "SAME_USER", message: "Pemohon tidak boleh menyetujui impornya sendiri." } as const;

    const meta = await maybeOne<{ store_id: string | null }>(tx, "select (select store_id::text from ad_store_links where account_id = $1 order by starts_on limit 1) as store_id", [s.account_id]);
    // Audit koreksi untuk baris yang nilainya berubah.
    await tx.query(
      `insert into audit_log (store_id, actor_id, entity, entity_id, action, before_redacted, after_redacted, reason)
       select $3::uuid, $4::uuid, 'ad_insight', st.ad_ext || ':' || st.report_date::text, 'ad_insight.corrected',
              jsonb_build_object('spend', i.spend::text, 'impressions', i.impressions, 'link_clicks', i.link_clicks, 'source_kind', i.source_kind),
              jsonb_build_object('spend', st.spend::text, 'impressions', st.impressions, 'link_clicks', st.link_clicks, 'source_kind', 'csv_recovery'),
              'Impor CSV cadangan disetujui'
         from ad_insight_staging st
         join ads a on a.account_id = $2 and a.ad_ext = st.ad_ext
         join ad_insights i on i.ad_id = a.id and i.report_date = st.report_date
        where st.window_id = $1 and (i.spend is distinct from st.spend or i.impressions is distinct from st.impressions or i.link_clicks is distinct from st.link_clicks)`,
      [s.window_id, s.account_id, meta?.store_id ?? null, input.approverId],
    );
    await tx.query(
      `insert into ad_insights (account_id, ad_id, report_date, spend, currency, impressions, link_clicks, source_kind, source_run_id, window_id, observed_at)
       select $2::uuid, a.id, st.report_date, st.spend, st.currency, st.impressions, st.link_clicks, 'csv_recovery', w.source_run_id, w.id, $3::timestamptz
         from ad_insight_staging st join ads a on a.account_id = $2 and a.ad_ext = st.ad_ext join ad_sync_windows w on w.id = st.window_id
        where st.window_id = $1
       on conflict (ad_id, report_date) do update set
         spend = excluded.spend, impressions = excluded.impressions, link_clicks = excluded.link_clicks,
         source_kind = 'csv_recovery', source_run_id = excluded.source_run_id, window_id = excluded.window_id, observed_at = excluded.observed_at
         where ad_insights.observed_at <= excluded.observed_at`,
      [s.window_id, s.account_id, input.now],
    );
    await tx.query("delete from ad_insight_staging where window_id = $1", [s.window_id]);
    await tx.query("update ad_sync_windows set report_kind = 'daily', status = 'published', published_at = $2, completed_at = $2 where id = $1", [s.window_id, input.now]);
    await tx.query("update sync_runs set status = 'succeeded' where id = (select source_run_id from ad_sync_windows where id = $1)", [s.window_id]);
    await tx.query("update ad_sources set status = 'active', approved_by = $2, approved_at = $3 where id = $1", [s.id, input.approverId, input.now]);
    await tx.query(
      "insert into audit_log (store_id, actor_id, entity, entity_id, action, after_redacted, reason) values ($1, $2, 'ad_source', $3, 'ad_source.csv_approved', $4::jsonb, 'Impor CSV cadangan disetujui')",
      [meta?.store_id ?? null, input.approverId, s.id, JSON.stringify({ rows: s.row_count, from: s.starts_on, to: s.ends_on })],
    );
    if (meta?.store_id) {
      await appendOutbox(tx, meta.store_id, "ad", null);
      await appendOutbox(tx, meta.store_id, "source", null);
    }
    return { ok: true, rows: s.row_count, replay: false } as const;
  }, pool);
}

export async function rejectCsvImport(pool: Pool, input: { storeUuid: string; sourceId: string; actorId: string; reason: string }): Promise<boolean> {
  return withTx(async (tx) => {
    const s = await maybeOne<{ window_id: string }>(
      tx,
      `update ad_sources s set status = 'rejected' where s.id = $1 and s.status = 'pending_approval'
          and exists (select 1 from ad_store_links l where l.account_id = s.account_id and l.store_id = $2)
        returning window_id::text`,
      [input.sourceId, input.storeUuid],
    );
    if (!s) return false;
    await tx.query("delete from ad_insight_staging where window_id = $1", [s.window_id]);
    await tx.query("update ad_sync_windows set status = 'failed', error_code = 'REJECTED' where id = $1", [s.window_id]);
    await tx.query("insert into audit_log (store_id, actor_id, entity, entity_id, action, reason) values ($1, $2, 'ad_source', $3, 'ad_source.csv_rejected', $4)", [input.storeUuid, input.actorId, input.sourceId, input.reason.slice(0, 200)]);
    return true;
  }, pool);
}
