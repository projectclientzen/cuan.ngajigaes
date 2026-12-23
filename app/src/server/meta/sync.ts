// Sinkron Meta Ads Insights baca saja (ERD 11.3, Brief Hermes 5, PRD 18).
//   1. ambil SEMUA halaman ke area staging (per jendela), dengan perlindungan kursor berulang dan batas halaman,
//   2. validasi identitas, periode, mata uang, duplikat dan induk,
//   3. terbitkan dalam SATU transaksi atomik (upsert menurut (iklan, tanggal)); hasil lama yang terlambat diabaikan,
//   4. bila ada halaman yang gagal: snapshot lengkap terakhir tetap aktif dan saran ditahan (lihat domain/meta.ts).
// Tidak ada operasi tulis ke Meta. Token tidak pernah masuk log, kursor atau pesan galat.
import type { Pool } from "pg";
import { addDays, isValidTimeZone, localDate, type IsoDay } from "@/domain/meta";
import { appendOutbox } from "../db/outbox";
import { maybeOne, rows, withTx } from "../db/tx";
import type { Queryable } from "../db/tx";
import type { MetaConfig } from "./config";
import { codeOf, MetaAccessError, MetaError, MetaRateLimitError, safeMetaError, type MetaErrorCode } from "./errors";
import type { DailyQuery, MetaDailyRow, MetaLevel, MetaPeriodRow, MetaReadClient, PeriodQuery } from "./source";
import { NO_FILTER_HASH, paramsHash } from "./util";

export interface SyncDeps {
  client: MetaReadClient;
  now: () => Date;
  config: MetaConfig;
  /** Jeda antar percobaan (injeksi untuk uji). */
  sleep?: (ms: number) => Promise<void>;
  /** Acak 0..1 untuk variasi jeda. */
  rand?: () => number;
}

export type DailyKind = "daily" | "nightly" | "backfill" | "manual";

export interface SyncResult {
  runId: string | null;
  windowId: string | null;
  status: "published" | "partial" | "failed" | "superseded" | "skipped";
  pages: number;
  rows: number;
  errorCode: MetaErrorCode | null;
  message: string | null;
}

interface AccountRow {
  id: string;
  account_ext: string;
  name: string;
  timezone_name: string;
  currency: string;
  enabled: boolean;
  connection_id: string;
}

/** Jendela running yang lebih tua dari ini dianggap mati dan dibebaskan. */
const RUNNING_TTL_MS = 15 * 60_000;
const MAX_ATTEMPTS = 3;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DEC_RE = /^\d+(\.\d{1,4})?$/;
const EXT_RE = /^\d+$/;

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const lockKey = (accountId: string, kind: string) => `meta:${accountId}:${kind}`;

async function lock(tx: Queryable, accountId: string, kind: string): Promise<void> {
  await tx.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [lockKey(accountId, kind)]);
}

async function loadAccount(q: Queryable, accountId: string): Promise<AccountRow> {
  const a = await maybeOne<AccountRow>(
    q,
    "select id::text, account_ext, name, timezone_name, currency, enabled, connection_id::text from ad_accounts where id = $1",
    [accountId],
  );
  if (!a) throw new MetaError("ACCOUNT_MISMATCH", "Akun iklan tidak ditemukan.");
  return a;
}

async function linkedStores(q: Queryable, accountId: string, today: IsoDay): Promise<string[]> {
  const r = await rows<{ store_id: string }>(
    q,
    `select distinct store_id::text from ad_store_links
      where account_id = $1 and starts_on <= $2 and (ends_on is null or ends_on >= $2)`,
    [accountId, today],
  );
  return r.map((x) => x.store_id);
}

/** Ambil satu halaman dengan percobaan ulang terbatas: jeda bertambah dengan variasi acak. Akses ditolak tidak diulang. */
async function withRetry<T>(deps: SyncDeps, fn: () => Promise<T>): Promise<T> {
  const sleep = deps.sleep ?? realSleep;
  const rand = deps.rand ?? Math.random;
  let last: unknown;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      if (e instanceof MetaAccessError) throw e;
      if (attempt === MAX_ATTEMPTS - 1) break;
      const hint = e instanceof MetaRateLimitError ? e.retryAfterMs : null;
      const backoff = Math.min(60_000, 1000 * 2 ** attempt) * (0.5 + rand());
      await sleep(hint ?? backoff);
    }
  }
  throw last;
}

interface WindowCtx {
  account: AccountRow;
  runId: string;
  windowId: string;
  kind: DailyKind | "period";
  since: IsoDay;
  until: IsoDay;
  today: IsoDay;
  fetchStartedAt: Date;
}

export function defaultDailyRange(kind: DailyKind, tz: string, now: Date, cfg: MetaConfig): { since: IsoDay; until: IsoDay } {
  const today = localDate(tz, now);
  if (kind === "nightly") return { since: addDays(today, -cfg.recheckDays), until: addDays(today, -1) };
  if (kind === "backfill") return { since: addDays(today, -cfg.backfillDays), until: today };
  return { since: today, until: today };
}

async function finishRun(q: Queryable, runId: string, status: "succeeded" | "partial" | "failed", pages: number, rowsN: number, errors: unknown[], now: Date, watermark: Date | null): Promise<void> {
  await q.query(
    "update sync_runs set finished_at = $2, status = $3, page_count = $4, row_count = $5, errors = $6::jsonb, watermark = $7 where id = $1",
    [runId, now, status, pages, rowsN, JSON.stringify(errors.slice(0, 20)), watermark],
  );
}

/** Catat kegagalan tanpa menyentuh data terbit. Staging dibuang. */
async function failWindow(pool: Pool, ctx: WindowCtx, status: "partial" | "failed", e: unknown, pages: number, rowsN: number, deps: SyncDeps, report: "daily" | "period"): Promise<SyncResult> {
  const code = codeOf(e);
  const msg = safeMetaError(e);
  const now = deps.now();
  const access = e instanceof MetaAccessError;
  await withTx(async (tx) => {
    await tx.query("delete from ad_insight_staging where window_id = $1", [ctx.windowId]);
    await tx.query("update ad_sync_windows set status = $2, completed_at = $3, page_count = $4, row_count = $5, error_code = $6 where id = $1", [ctx.windowId, status, now, pages, rowsN, code]);
    await finishRun(tx, ctx.runId, status, pages, rowsN, [{ code, message: msg }], now, null);
    if (report === "daily") {
      await tx.query(
        `update ad_accounts set last_attempt_at = $2, last_attempt_status = $3,
                status = case when $4 then 'access_error' else status end,
                access_error = case when $4 then $5 else access_error end
          where id = $1`,
        [ctx.account.id, now, status, access, access ? code : null],
      );
    } else {
      await tx.query(
        `update ad_accounts set last_attempt_at = $2, last_period_status = $3,
                status = case when $4 then 'access_error' else status end,
                access_error = case when $4 then $5 else access_error end
          where id = $1`,
        [ctx.account.id, now, status, access, access ? code : null],
      );
    }
    if (access) await tx.query("update connections set status = 'error' where id = $1", [ctx.account.connection_id]);
    for (const s of await linkedStores(tx, ctx.account.id, ctx.today)) await appendOutbox(tx, s, "source", null);
  }, pool);
  return { runId: ctx.runId, windowId: ctx.windowId, status, pages, rows: rowsN, errorCode: code, message: msg };
}

/** Buka run + jendela. Mengembalikan null bila jendela bertumpang tindih sedang berjalan (satu pekerja per akun, jenis dan rentang). */
async function openWindow(pool: Pool, deps: SyncDeps, account: AccountRow, kind: DailyKind | "period", report: "daily" | "period", since: IsoDay, until: IsoDay, hash: string): Promise<WindowCtx | null> {
  const now = deps.now();
  return withTx(async (tx) => {
    await lock(tx, account.id, report);
    await tx.query(
      "update ad_sync_windows set status = 'failed', error_code = 'STALE_RUNNING', completed_at = $3 where account_id = $1 and report_kind = $2 and status = 'running' and fetch_started_at < $4",
      [account.id, report, now, new Date(now.getTime() - RUNNING_TTL_MS)],
    );
    const busy = await maybeOne<{ n: string }>(
      tx,
      "select count(*)::text as n from ad_sync_windows where account_id = $1 and report_kind = $2 and status = 'running' and starts_on <= $4 and ends_on >= $3",
      [account.id, report, since, until],
    );
    if (busy && busy.n !== "0") return null;
    const run = await maybeOne<{ id: string }>(
      tx,
      "insert into sync_runs (connection_id, kind, started_at, api_version, request_scope) values ($1, $2, $3, $4, $5::jsonb) returning id::text",
      [account.connection_id, kind === "period" ? "period" : kind, now, deps.config.graphVersion || null, JSON.stringify({ account: account.account_ext, since, until, report })],
    );
    const w = await maybeOne<{ id: string }>(
      tx,
      `insert into ad_sync_windows (account_id, source_run_id, report_kind, starts_on, ends_on, params_hash, fetch_started_at)
       values ($1, $2, $3, $4, $5, $6, $7) returning id::text`,
      [account.id, run!.id, report, since, until, hash, now],
    );
    return { account, runId: run!.id, windowId: w!.id, kind, since, until, today: localDate(account.timezone_name, now), fetchStartedAt: now } satisfies WindowCtx;
  }, pool);
}

function validateRow(r: MetaDailyRow, account: AccountRow, since: IsoDay, until: IsoDay): string | null {
  if (!EXT_RE.test(r.adExt) || !EXT_RE.test(r.adsetExt) || !EXT_RE.test(r.campaignExt)) return "ID iklan/ad set/kampanye bukan digit";
  if (!DATE_RE.test(r.date)) return "tanggal tidak valid";
  if (r.date < since || r.date > until) return "tanggal di luar rentang jendela";
  if (!DEC_RE.test(r.spend)) return "nominal belanja tidak valid";
  if (r.currency !== account.currency) return "mata uang baris berbeda dari akun";
  if (r.purchaseValue != null && !DEC_RE.test(r.purchaseValue)) return "nilai pembelian tidak valid";
  if (r.purchases != null && (!Number.isSafeInteger(r.purchases) || r.purchases < 0)) return "jumlah pembelian tidak valid";
  for (const v of [r.impressions, r.linkClicks]) if (v !== null && (!Number.isSafeInteger(v) || v < 0)) return "impresi/klik tidak valid";
  return null;
}

/**
 * Sinkron harian per iklan untuk satu akun dan rentang tanggal lokal akun.
 * Aman dijalankan berulang: upsert menurut (iklan, tanggal), total tidak berubah bila sumber tidak berubah.
 */
export async function runDailySync(pool: Pool, deps: SyncDeps, opts: { accountId: string; kind: DailyKind; since?: IsoDay; until?: IsoDay }): Promise<SyncResult> {
  const account = await loadAccount(pool, opts.accountId);
  const skipped = (message: string): SyncResult => ({ runId: null, windowId: null, status: "skipped", pages: 0, rows: 0, errorCode: null, message });
  if (!account.enabled) return skipped("Akun dinonaktifkan.");
  if (!isValidTimeZone(account.timezone_name)) return skipped("Zona waktu akun tidak valid.");
  const def = defaultDailyRange(opts.kind, account.timezone_name, deps.now(), deps.config);
  const since = opts.since ?? def.since;
  const until = opts.until ?? def.until;
  if (!DATE_RE.test(since) || !DATE_RE.test(until) || since > until) return skipped("Rentang tanggal tidak valid.");
  if (until > localDate(account.timezone_name, deps.now())) return skipped("Rentang melewati hari ini menurut zona akun.");

  const hash = paramsHash({ level: "ad", time_increment: 1, filters: {}, since, until });
  const ctx = await openWindow(pool, deps, account, opts.kind, "daily", since, until, hash);
  if (!ctx) return skipped("Jendela tumpang tindih sedang berjalan.");

  let pages = 0;
  let total = 0;
  try {
    // Identitas akun divalidasi SEBELUM statistik dimuat.
    const ident = await withRetry(deps, () => deps.client.getAccountIdentity(account.account_ext));
    if (ident.accountExt !== account.account_ext) throw new MetaError("ACCOUNT_MISMATCH", "ID akun dari sumber tidak cocok dengan konfigurasi.");
    if (ident.currency !== account.currency) {
      await pool.query(
        "insert into ad_insight_discrepancies (account_id, window_id, kind, detail) values ($1, $2, 'currency_mismatch', $3)",
        [account.id, ctx.windowId, `Mata uang sumber ${ident.currency} berbeda dari ${account.currency}.`],
      );
      throw new MetaError("CURRENCY_MISMATCH", "Mata uang akun berubah; tahan sampai ada kebijakan konversi.");
    }
    if (ident.timezoneName !== account.timezone_name || ident.name !== account.name) {
      await pool.query("update ad_accounts set timezone_name = $2, name = $3 where id = $1", [account.id, ident.timezoneName || account.timezone_name, ident.name || account.name]);
    }

    const seenKeys = new Set<string>();
    const seenCursors = new Set<string>();
    let cursor: string | null = null;
    for (;;) {
      if (pages >= deps.config.maxPages) throw new MetaError("TOO_MANY_PAGES", "Jumlah halaman melewati batas.");
      const q: DailyQuery = { accountExt: account.account_ext, since, until, cursor, limit: deps.config.pageSize };
      const res: { rows: MetaDailyRow[]; nextCursor: string | null } = await withRetry(deps, () => deps.client.listDailyInsights(q));
      pages++;
      const batch = res.rows.map((r) => ({ ...r, currency: r.currency || account.currency }));
      for (const r of batch) {
        const bad = validateRow(r, account, since, until);
        if (bad) throw new MetaError("INVALID_ROW", `Baris tidak valid: ${bad}.`);
        const key = `${r.adExt}|${r.date}`;
        if (seenKeys.has(key)) throw new MetaError("DUPLICATE_ROWS", "Iklan dan tanggal yang sama muncul dua kali.");
        seenKeys.add(key);
      }
      if (batch.length > 0) {
        await pool.query(
          `insert into ad_insight_staging (window_id, page_no, campaign_ext, campaign_name, adset_ext, adset_name, ad_ext, ad_name, report_date, spend, impressions, link_clicks, currency, purchases, purchase_value)
           select $1, $2, * from unnest($3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::date[], $10::numeric[], $11::bigint[], $12::bigint[], $13::text[], $14::bigint[], $15::numeric[])`,
          [
            ctx.windowId, pages,
            batch.map((r) => r.campaignExt), batch.map((r) => r.campaignName), batch.map((r) => r.adsetExt), batch.map((r) => r.adsetName),
            batch.map((r) => r.adExt), batch.map((r) => r.adName), batch.map((r) => r.date), batch.map((r) => r.spend),
            batch.map((r) => r.impressions), batch.map((r) => r.linkClicks), batch.map((r) => r.currency),
            batch.map((r) => r.purchases ?? null), batch.map((r) => r.purchaseValue ?? null),
          ],
        );
        total += batch.length;
      }
      cursor = res.nextCursor;
      if (!cursor) break;
      if (seenCursors.has(cursor)) throw new MetaError("CURSOR_LOOP", "Kursor paginasi berulang.");
      seenCursors.add(cursor);
    }

    await checkParents(pool, ctx);
    return await publishDaily(pool, ctx, deps, pages, total);
  } catch (e) {
    const status = pages > 0 && !(e instanceof MetaAccessError) ? "partial" : "failed";
    return failWindow(pool, ctx, status, e, pages, total, deps, "daily");
  }
}

/** Induk iklan/ad set yang berbeda dari data tersimpan: karantina, jangan dipindahkan diam-diam (ERD 11.1). */
async function checkParents(pool: Pool, ctx: WindowCtx): Promise<void> {
  const bad = await rows<{ ad_ext: string; detail: string }>(
    pool,
    `select s.ad_ext, 'iklan ' || s.ad_ext || ' pindah ad set ' || st.adset_ext || ' -> ' || s.adset_ext as detail
       from ad_insight_staging s
       join ads a on a.account_id = $2 and a.ad_ext = s.ad_ext
       join ad_sets st on st.id = a.adset_id
      where s.window_id = $1 and st.adset_ext <> s.adset_ext
     union
     select s.adset_ext, 'ad set ' || s.adset_ext || ' pindah kampanye ' || c.campaign_ext || ' -> ' || s.campaign_ext
       from ad_insight_staging s
       join ad_sets st on st.account_id = $2 and st.adset_ext = s.adset_ext
       join ad_campaigns c on c.id = st.campaign_id
      where s.window_id = $1 and c.campaign_ext <> s.campaign_ext`,
    [ctx.windowId, ctx.account.id],
  );
  if (bad.length > 0) {
    for (const b of bad.slice(0, 50)) {
      await pool.query("insert into ad_insight_discrepancies (account_id, ad_ext, window_id, kind, detail) values ($1, $2, $3, 'parent_conflict', $4)", [ctx.account.id, b.ad_ext, ctx.windowId, b.detail]);
    }
    throw new MetaError("PARENT_CONFLICT", `${bad.length} baris dikarantina karena induk berubah.`);
  }
}

async function publishDaily(pool: Pool, ctx: WindowCtx, deps: SyncDeps, pages: number, total: number): Promise<SyncResult> {
  const now = deps.now();
  const acc = ctx.account.id;
  const out = await withTx(async (tx) => {
    await lock(tx, acc, "daily");
    const newer = await maybeOne<{ x: number }>(
      tx,
      `select 1 as x from ad_sync_windows where account_id = $1 and report_kind = 'daily' and status = 'published'
          and fetch_started_at > $2 and starts_on <= $4 and ends_on >= $3 limit 1`,
      [acc, ctx.fetchStartedAt, ctx.since, ctx.until],
    );
    if (newer) {
      await tx.query("delete from ad_insight_staging where window_id = $1", [ctx.windowId]);
      await tx.query("update ad_sync_windows set status = 'superseded', completed_at = $2, page_count = $3, row_count = $4 where id = $1", [ctx.windowId, now, pages, total]);
      await finishRun(tx, ctx.runId, "succeeded", pages, total, [{ code: "SUPERSEDED", message: "Hasil lama yang datang terlambat diabaikan." }], now, null);
      return "superseded" as const;
    }
    const stores = await linkedStores(tx, acc, ctx.today);
    const auditStore = stores[0] ?? null;

    await tx.query(
      `insert into ad_campaigns (account_id, campaign_ext, name)
         select distinct on (campaign_ext) $2::uuid, campaign_ext, campaign_name from ad_insight_staging where window_id = $1
          order by campaign_ext, report_date desc, id desc
       on conflict (account_id, campaign_ext) do update set name = excluded.name where ad_campaigns.name is distinct from excluded.name`,
      [ctx.windowId, acc],
    );
    await tx.query(
      `insert into ad_sets (account_id, campaign_id, adset_ext, name)
         select distinct on (s.adset_ext) $2::uuid, c.id, s.adset_ext, s.adset_name
           from ad_insight_staging s join ad_campaigns c on c.account_id = $2 and c.campaign_ext = s.campaign_ext
          where s.window_id = $1 order by s.adset_ext, s.report_date desc, s.id desc
       on conflict (account_id, adset_ext) do update set name = excluded.name where ad_sets.name is distinct from excluded.name`,
      [ctx.windowId, acc],
    );
    await tx.query(
      `insert into ads (account_id, adset_id, ad_ext, name, first_seen_at, last_seen_at)
         select distinct on (s.ad_ext) $2::uuid, st.id, s.ad_ext, s.ad_name, $3::timestamptz, $3::timestamptz
           from ad_insight_staging s join ad_sets st on st.account_id = $2 and st.adset_ext = s.adset_ext
          where s.window_id = $1 order by s.ad_ext, s.report_date desc, s.id desc
       on conflict (account_id, ad_ext) do update set name = excluded.name, last_seen_at = excluded.last_seen_at
         where ads.name is distinct from excluded.name or ads.last_seen_at < excluded.last_seen_at`,
      [ctx.windowId, acc, now],
    );

    // Koreksi: simpan nilai lama di audit_log sebelum diganti (ERD 11.2).
    await tx.query(
      `insert into audit_log (store_id, entity, entity_id, action, before_redacted, after_redacted, reason)
       select $3::uuid, 'ad_insight', a.ad_ext || ':' || s.report_date::text, 'ad_insight.corrected',
              jsonb_build_object('spend', i.spend::text, 'impressions', i.impressions, 'link_clicks', i.link_clicks, 'purchases', i.purchases, 'purchase_value', i.purchase_value::text, 'source_kind', i.source_kind),
              jsonb_build_object('spend', s.spend::text, 'impressions', s.impressions, 'link_clicks', s.link_clicks, 'purchases', coalesce(s.purchases, i.purchases), 'purchase_value', coalesce(s.purchase_value, i.purchase_value)::text, 'source_kind', 'meta_api'),
              'Koreksi dari sumber Meta (' || $4::text || ')'
         from ad_insight_staging s
         join ads a on a.account_id = $2 and a.ad_ext = s.ad_ext
         join ad_insights i on i.ad_id = a.id and i.report_date = s.report_date
        where s.window_id = $1 and i.observed_at <= $5
          and (i.spend is distinct from s.spend or i.impressions is distinct from s.impressions
               or i.link_clicks is distinct from s.link_clicks or i.source_kind <> 'meta_api'
               or (s.purchases is not null and i.purchases is distinct from s.purchases)
               or (s.purchase_value is not null and i.purchase_value is distinct from s.purchase_value))`,
      [ctx.windowId, acc, auditStore, ctx.kind, ctx.fetchStartedAt],
    );

    const up = await maybeOne<{ inserted: string; updated: string }>(
      tx,
      `with up as (
         insert into ad_insights (account_id, ad_id, report_date, spend, currency, impressions, link_clicks, purchases, purchase_value, source_kind, source_run_id, window_id, observed_at)
         select $2::uuid, a.id, s.report_date, s.spend, s.currency, s.impressions, s.link_clicks, s.purchases, s.purchase_value, 'meta_api', $3::uuid, $1::uuid, $4::timestamptz
           from ad_insight_staging s join ads a on a.account_id = $2 and a.ad_ext = s.ad_ext
          where s.window_id = $1
         on conflict (ad_id, report_date) do update set
           spend = excluded.spend, currency = excluded.currency, impressions = excluded.impressions, link_clicks = excluded.link_clicks,
           purchases = coalesce(excluded.purchases, ad_insights.purchases), purchase_value = coalesce(excluded.purchase_value, ad_insights.purchase_value),
           source_kind = 'meta_api', source_run_id = excluded.source_run_id, window_id = excluded.window_id, observed_at = excluded.observed_at
           where ad_insights.observed_at <= excluded.observed_at
         returning (xmax = 0) as inserted)
       select count(*) filter (where inserted)::text as inserted, count(*) filter (where not inserted)::text as updated from up`,
      [ctx.windowId, acc, ctx.runId, ctx.fetchStartedAt],
    );

    // Baris lama yang hilang dari respons baru: tandai selisih, JANGAN jadikan nol.
    await tx.query(
      `insert into ad_insight_discrepancies (account_id, ad_id, ad_ext, report_date, window_id, kind, old_spend, detail)
       select $2::uuid, i.ad_id, a.ad_ext, i.report_date, $1::uuid, 'missing_in_new', i.spend, 'Baris lama tidak ada pada respons baru; periksa ulang sebelum diganti.'
         from ad_insights i join ads a on a.id = i.ad_id
        where i.account_id = $2 and i.report_date between $3::date and $4::date
          and not exists (select 1 from ad_insight_staging s where s.window_id = $1 and s.ad_ext = a.ad_ext and s.report_date = i.report_date)
       on conflict (account_id, ad_id, report_date, kind) where status = 'open' and ad_id is not null do nothing`,
      [ctx.windowId, acc, ctx.since, ctx.until],
    );
    await tx.query(
      `update ad_insight_discrepancies d set status = 'resolved', resolved_at = $3
        where d.account_id = $2 and d.status = 'open' and d.kind = 'missing_in_new'
          and exists (select 1 from ad_insight_staging s join ads a on a.account_id = $2 and a.ad_ext = s.ad_ext
                       where s.window_id = $1 and a.id = d.ad_id and s.report_date = d.report_date)`,
      [ctx.windowId, acc, now],
    );
    // Angka Meta menggantikan cakupan CSV yang sama tanpa penjumlahan (kunci unik sudah menjamin satu fakta).
    await tx.query(
      "update ad_sources set status = 'superseded', superseded_at = $4 where account_id = $1 and source_kind = 'csv_recovery' and status = 'active' and starts_on >= $2 and ends_on <= $3",
      [acc, ctx.since, ctx.until, now],
    );

    await tx.query("delete from ad_insight_staging where window_id = $1", [ctx.windowId]);
    await tx.query("update ad_sync_windows set status = 'published', completed_at = $2, published_at = $2, page_count = $3, row_count = $4 where id = $1", [ctx.windowId, now, pages, total]);
    await finishRun(tx, ctx.runId, "succeeded", pages, total, [], now, now);
    // last_complete_at hanya maju bila jendela mencakup hari berjalan akun (laporan harian berjalan lengkap).
    const coversToday = ctx.until >= ctx.today;
    await tx.query(
      `update ad_accounts set status = 'ok', access_error = null, last_attempt_at = $2, last_attempt_status = 'succeeded',
              last_complete_at = case when $3 then $2 else last_complete_at end
        where id = $1`,
      [acc, now, coversToday],
    );
    await tx.query("update connections set status = 'live', last_success_at = case when $2 then $3 else last_success_at end where id = $1", [ctx.account.connection_id, coversToday, now]);
    for (const s of stores) {
      await appendOutbox(tx, s, "ad", null);
      await appendOutbox(tx, s, "source", null);
    }
    return { inserted: Number(up?.inserted ?? 0), updated: Number(up?.updated ?? 0) };
  }, pool);
  if (out === "superseded") return { runId: ctx.runId, windowId: ctx.windowId, status: "superseded", pages, rows: total, errorCode: null, message: "Hasil lama diabaikan." };
  return { runId: ctx.runId, windowId: ctx.windowId, status: "published", pages, rows: total, errorCode: null, message: null };
}

// ---------- reach dan frequency (laporan rentang) ----------

function validatePeriodRow(r: MetaPeriodRow, level: MetaLevel): string | null {
  if (r.level !== level) return "tingkat baris tidak sama dengan permintaan";
  if (!EXT_RE.test(r.entityExt)) return "ID entitas bukan digit";
  if (r.reach !== null && (!Number.isSafeInteger(r.reach) || r.reach < 0)) return "reach tidak valid";
  if (r.frequency !== null && !/^\d+(\.\d{1,4})?$/.test(r.frequency)) return "frequency tidak valid";
  return null;
}

/**
 * Reach dan frequency untuk SATU tingkat dan rentang penuh, diambil langsung dari sumber.
 * Tidak pernah dijumlahkan dari data harian; tidak mengubah belanja. Gagal = hanya penilaian fatigue yang ditahan.
 */
export async function runPeriodSync(pool: Pool, deps: SyncDeps, opts: { accountId: string; level: MetaLevel; since: IsoDay; until: IsoDay }): Promise<SyncResult> {
  const account = await loadAccount(pool, opts.accountId);
  const skipped = (message: string): SyncResult => ({ runId: null, windowId: null, status: "skipped", pages: 0, rows: 0, errorCode: null, message });
  if (!account.enabled) return skipped("Akun dinonaktifkan.");
  if (!DATE_RE.test(opts.since) || !DATE_RE.test(opts.until) || opts.since > opts.until) return skipped("Rentang tanggal tidak valid.");
  const hash = paramsHash({ level: opts.level, time_increment: "all_days", filters: {} });
  const ctx = await openWindow(pool, deps, account, "period", "period", opts.since, opts.until, hash);
  if (!ctx) return skipped("Jendela periode tumpang tindih sedang berjalan.");

  let pages = 0;
  const got: MetaPeriodRow[] = [];
  try {
    const ident = await withRetry(deps, () => deps.client.getAccountIdentity(account.account_ext));
    if (ident.accountExt !== account.account_ext) throw new MetaError("ACCOUNT_MISMATCH", "ID akun dari sumber tidak cocok dengan konfigurasi.");
    const seen = new Set<string>();
    const cursors = new Set<string>();
    let cursor: string | null = null;
    for (;;) {
      if (pages >= deps.config.maxPages) throw new MetaError("TOO_MANY_PAGES", "Jumlah halaman melewati batas.");
      const q: PeriodQuery = { accountExt: account.account_ext, level: opts.level, since: opts.since, until: opts.until, cursor, limit: deps.config.pageSize };
      const res: { rows: MetaPeriodRow[]; nextCursor: string | null } = await withRetry(deps, () => deps.client.listPeriodMetrics(q));
      pages++;
      for (const r of res.rows) {
        const bad = validatePeriodRow(r, opts.level);
        if (bad) throw new MetaError("INVALID_ROW", `Baris periode tidak valid: ${bad}.`);
        if (seen.has(r.entityExt)) throw new MetaError("DUPLICATE_ROWS", "Entitas yang sama muncul dua kali.");
        seen.add(r.entityExt);
        got.push(r);
      }
      cursor = res.nextCursor;
      if (!cursor) break;
      if (cursors.has(cursor)) throw new MetaError("CURSOR_LOOP", "Kursor paginasi berulang.");
      cursors.add(cursor);
    }
    const now = deps.now();
    await withTx(async (tx) => {
      await lock(tx, account.id, "period");
      // Kepemilikan: hanya entitas milik akun ini pada tingkat yang diminta yang disimpan.
      const own = new Set(
        (await rows<{ e: string }>(
          tx,
          opts.level === "account"
            ? "select account_ext as e from ad_accounts where id = $1"
            : opts.level === "campaign"
              ? "select campaign_ext as e from ad_campaigns where account_id = $1"
              : opts.level === "adset"
                ? "select adset_ext as e from ad_sets where account_id = $1"
                : "select ad_ext as e from ads where account_id = $1",
          [account.id],
        )).map((x) => x.e),
      );
      const keep = got.filter((r) => own.has(r.entityExt));
      for (const r of keep) {
        await tx.query(
          `insert into ad_period_metrics (account_id, level, entity_ext, starts_on, ends_on, filter_hash, reach, frequency, source_run_id, window_id, observed_at)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
           on conflict (account_id, level, entity_ext, starts_on, ends_on, filter_hash) do update set
             reach = excluded.reach, frequency = excluded.frequency, source_run_id = excluded.source_run_id, window_id = excluded.window_id, observed_at = excluded.observed_at
             where ad_period_metrics.observed_at <= excluded.observed_at`,
          [account.id, opts.level, r.entityExt, opts.since, opts.until, NO_FILTER_HASH, r.reach, r.frequency, ctx.runId, ctx.windowId, ctx.fetchStartedAt],
        );
      }
      await tx.query("update ad_sync_windows set status = 'published', completed_at = $2, published_at = $2, page_count = $3, row_count = $4 where id = $1", [ctx.windowId, now, pages, keep.length]);
      await finishRun(tx, ctx.runId, "succeeded", pages, keep.length, got.length === keep.length ? [] : [{ code: "UNOWNED_SKIPPED", message: `${got.length - keep.length} entitas bukan milik akun dilewati.` }], now, now);
      await tx.query(
        "update ad_accounts set last_attempt_at = $2, last_period_status = 'succeeded', last_period_complete_at = $2 where id = $1",
        [account.id, now],
      );
      for (const s of await linkedStores(tx, account.id, ctx.today)) await appendOutbox(tx, s, "ad", null);
    }, pool);
    return { runId: ctx.runId, windowId: ctx.windowId, status: "published", pages, rows: got.length, errorCode: null, message: null };
  } catch (e) {
    return failWindow(pool, ctx, pages > 0 && !(e instanceof MetaAccessError) ? "partial" : "failed", e, pages, got.length, deps, "period");
  }
}
