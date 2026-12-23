// Rekonsiliasi Meta 7 hari tutup (A1 · H02, U25). Dua penyimpanan dengan kontrak sama:
//  - PostgreSQL (sesi bertoko UUID): tabel ad_reconciliations, satu transaksi dengan audit dan outbox.
//  - Demo: memori proses lewat DemoState, dengan akun iklan simulasi dan baris insight fixture.
// Input manusia: angka Ads Manager (belanja, impresi, klik tautan) dan opsional ekspor CSV per iklan per hari.
// Modul ini tidak memanggil Meta dan tidak mengubah angka iklan.
import { createHash, randomUUID } from "node:crypto";
import { effectivePermissions } from "@/domain/permissions";
import { parseAdsCsv } from "@/domain/csv-ads";
import { localDate, type IsoDay } from "@/domain/meta";
import {
  compareRecon,
  csvTotalsProblem,
  defaultReconRange,
  evidenceProblem,
  isReconFresh,
  appHash,
  parseDec4,
  validateReconRange,
  type AppInsightRow,
  type ExpectedRow,
  type ReconComparison,
  type ReconStatus,
} from "@/domain/rekonsiliasi";
import type { ReconCreateRequest, ReconLineDto, ReconReviewRequest, ReconRowDto, ReconSummary } from "@/types/api";
import { audit } from "../audit";
import { confirmMfaCode, type AuthContext } from "../auth";
import { storeRoles } from "../auth-grants";
import { loadAccess } from "../auth-session";
import { getClock } from "../dataset";
import { appendOutbox } from "../db/outbox";
import { getPool } from "../db/pool";
import { maybeOne, rows, withTx } from "../db/tx";
import { demoState } from "../demo-state";
import { getRepository } from "../repo";
import { publishFixtureChange } from "../live";

export interface ReconAccount {
  account_ext: string;
  name: string;
  currency: string;
  timezone_name: string;
}

export type ReconError = { ok: false; status: 404 | 409 | 422 | 429; code: string; message: string };
export type CreateOutcome = { ok: true; row: ReconRowDto; replay: boolean } | ReconError;
export type ReviewOutcome = { ok: true; row: ReconRowDto } | ReconError;

export interface ReconList {
  accounts: ReconAccount[];
  default_range: { from: IsoDay; to: IsoDay };
  reconciliations: ReconRowDto[];
  summary: ReconSummary;
  /** true = pengguna sesi satu-satunya peninjau aktif (test/live). */
  sole_reviewer?: boolean;
}

export interface ReconStore {
  list(ctx: AuthContext): Promise<ReconList>;
  summary(ctx: AuthContext): Promise<ReconSummary>;
  create(ctx: AuthContext, req: ReconCreateRequest): Promise<CreateOutcome>;
  review(ctx: AuthContext, id: string, req: ReconReviewRequest): Promise<ReviewOutcome>;
}

const WIB = 7 * 3_600_000;
const wibIso = (d: Date): string => new Date(d.getTime() + WIB).toISOString().slice(0, 19) + "+07:00";
const fail = (status: ReconError["status"], code: string, message: string): ReconError => ({ ok: false, status, code, message });

export const DEMO_ACCOUNT: ReconAccount = { account_ext: "1200000000000", name: "Akun iklan simulasi", currency: "IDR", timezone_name: "Asia/Jakarta" };
/** ID iklan demo berupa digit (parser CSV mewajibkan digit). Hanya untuk simulasi. */
export const demoAdExt = (adId: number): string => `1200000000${String(adId + 1).padStart(3, "0")}`;

const NONE: ReconSummary = { status: "none", from: null, to: null, reviewed_at: null, discrepancy_count: 0, matched_fresh: false, data_changed: false };

interface LatestPerAccount {
  status: ReconStatus;
  from: IsoDay;
  to: IsoDay;
  reviewedAt: string | null;
  discrepancyCount: number;
  dataChanged: boolean;
}

/** Ringkasan lintas akun: terburuk menang. Akun tanpa rekonsiliasi membuat status none. */
export function summarizeRecon(perAccount: readonly (LatestPerAccount | null)[], today: IsoDay): ReconSummary {
  if (perAccount.length === 0 || perAccount.some((x) => x === null)) return { ...NONE };
  const xs = perAccount as LatestPerAccount[];
  const rank: Record<ReconStatus, number> = { mismatch: 0, pending_review: 1, matched: 2 };
  const worst = xs.reduce((m, x) => (rank[x.status] < rank[m.status] ? x : m));
  const allMatched = xs.every((x) => x.status === "matched");
  const dataChanged = xs.some((x) => x.status === "matched" && x.dataChanged);
  return {
    status: worst.status,
    from: worst.from,
    to: worst.to,
    reviewed_at: worst.reviewedAt,
    discrepancy_count: xs.reduce((n, x) => n + x.discrepancyCount, 0),
    matched_fresh: allMatched && !dataChanged && xs.every((x) => isReconFresh(x.to, today)),
    data_changed: dataChanged,
  };
}

interface Prepared {
  cmp: ReconComparison;
  expectedRows: ExpectedRow[] | null;
  kind: "totals" | "csv";
  fileSha: string | null;
}

/** Validasi masukan dan bandingkan dengan baris aplikasi. Dipakai bersama oleh penyimpanan demo dan PostgreSQL. */
export function prepareRecon(req: ReconCreateRequest, account: ReconAccount, app: readonly AppInsightRow[], today: IsoDay): { ok: true; value: Prepared } | ReconError {
  const rangeProblem = validateReconRange(req.from, req.to, today);
  if (rangeProblem) return fail(422, "INVALID_RANGE", rangeProblem);
  if (parseDec4(req.expected_spend) === null) return fail(422, "VALIDATION", "Belanja Ads Manager harus angka desimal tanpa pemisah ribuan.");
  const expected = { spend: req.expected_spend.trim(), impressions: req.expected_impressions, linkClicks: req.expected_link_clicks };
  let expectedRows: ExpectedRow[] | null = null;
  let fileSha: string | null = null;
  if (req.csv && req.csv.trim() !== "") {
    const parsed = parseAdsCsv(req.csv, account.currency);
    if (parsed.errors.length) return fail(422, "INVALID_CSV", parsed.errors.slice(0, 10).join(" "));
    const p = csvTotalsProblem(parsed.rows, expected, req.from, req.to);
    if (p) return fail(422, "CSV_TOTALS_MISMATCH", p);
    expectedRows = parsed.rows.map((r) => ({ adExt: r.adExt, date: r.date, spend: r.spend, impressions: r.impressions, linkClicks: r.linkClicks }));
    fileSha = createHash("sha256").update(req.csv).digest("hex");
  }
  if (app.length === 0 && parseDec4(expected.spend) === 0n && expected.impressions === 0 && expected.linkClicks === 0) {
    return fail(409, "NO_APP_DATA", "Aplikasi belum menyimpan data iklan pada rentang ini. Rekonsiliasi kosong tidak boleh dianggap cocok.");
  }
  return { ok: true, value: { cmp: compareRecon({ expected, expectedRows, app }), expectedRows, kind: expectedRows ? "csv" : "totals", fileSha } };
}

const lineDtos = (lines: readonly ReconLineDto[]): ReconLineDto[] => lines.map((l) => ({ ...l }));

// ───────────────────────── Demo (memori proses) ─────────────────────────

export interface DemoRecon {
  id: string;
  from: IsoDay;
  to: IsoDay;
  status: ReconStatus;
  expected: { spend: string; impressions: number; link_clicks: number };
  actual: { spend: string; impressions: number | null; link_clicks: number | null };
  kind: "totals" | "csv";
  rowCount: number;
  discrepancyCount: number;
  lines: ReconLineDto[];
  truncated: boolean;
  actualHash: string;
  fileSha: string | null;
  createdBy: { id: string; name: string };
  createdAt: Date;
  reviewedBy: { id: string; name: string } | null;
  reviewedAt: Date | null;
  evidence: string | null;
  note: string | null;
}

async function demoAppRows(storeId: string, from: IsoDay, to: IsoDay): Promise<AppInsightRow[]> {
  const repo = getRepository();
  const [ads, insights] = await Promise.all([repo.getAds(storeId), repo.getInsights(storeId)]);
  const extOf = new Map(ads.map((a) => [a.id, a.ext ?? demoAdExt(a.id)]));
  return insights
    .filter((i) => i.date >= from && i.date <= to && extOf.has(i.ad))
    .map((i) => ({ adExt: extOf.get(i.ad)!, date: i.date, spend: String(i.spend), impressions: i.impressions, linkClicks: i.linkClicks }));
}

function demoDto(ctx: AuthContext, r: DemoRecon, current: boolean): ReconRowDto {
  return {
    id: r.id,
    account_ext: DEMO_ACCOUNT.account_ext,
    account_name: DEMO_ACCOUNT.name,
    from: r.from,
    to: r.to,
    status: r.status,
    currency: "IDR",
    expected: r.expected,
    actual: r.actual,
    input_kind: r.kind,
    row_count: r.rowCount,
    discrepancy_count: r.discrepancyCount,
    discrepancies: lineDtos(r.lines),
    truncated: r.truncated,
    created_by: r.createdBy.name,
    created_at: wibIso(r.createdAt),
    reviewed_by: r.reviewedBy?.name ?? null,
    reviewed_at: r.reviewedAt ? wibIso(r.reviewedAt) : null,
    evidence_ref: r.evidence,
    review_note: r.note,
    created_by_me: r.createdBy.id === ctx.user.id,
    current,
  };
}

const demoStore: ReconStore = {
  async list(ctx) {
    const st = await demoState(ctx.storeId);
    const now = getClock().now();
    const today = localDate(DEMO_ACCOUNT.timezone_name, now);
    const out: ReconRowDto[] = [];
    for (const r of [...st.reconciliations].reverse()) {
      const current = r.status === "pending_review" || r.status === "matched" ? appHash(await demoAppRows(ctx.storeId, r.from, r.to)) === r.actualHash : true;
      out.push(demoDto(ctx, r, current));
    }
    return { accounts: [DEMO_ACCOUNT], default_range: defaultReconRange(today), reconciliations: out, summary: await this.summary(ctx) };
  },
  async summary(ctx) {
    const st = await demoState(ctx.storeId);
    const today = localDate(DEMO_ACCOUNT.timezone_name, getClock().now());
    const last = [...st.reconciliations].sort((a, b) => (a.to === b.to ? a.createdAt.getTime() - b.createdAt.getTime() : a.to < b.to ? -1 : 1)).at(-1);
    if (!last) return summarizeRecon([null], today);
    const dataChanged = appHash(await demoAppRows(ctx.storeId, last.from, last.to)) !== last.actualHash;
    return summarizeRecon([{ status: last.status, from: last.from, to: last.to, reviewedAt: last.reviewedAt ? wibIso(last.reviewedAt) : null, discrepancyCount: last.discrepancyCount, dataChanged }], today);
  },
  async create(ctx, req) {
    if (req.account_ext !== DEMO_ACCOUNT.account_ext) return fail(404, "NOT_FOUND", "Akun iklan tidak ditemukan pada toko ini.");
    const st = await demoState(ctx.storeId);
    const now = getClock().now();
    const app = await demoAppRows(ctx.storeId, req.from, req.to);
    const prep = prepareRecon(req, DEMO_ACCOUNT, app, localDate(DEMO_ACCOUNT.timezone_name, now));
    if (!prep.ok) return prep;
    const { cmp, kind, fileSha, expectedRows } = prep.value;
    if (fileSha) {
      const dup = st.reconciliations.find((r) => r.fileSha === fileSha && r.from === req.from && r.to === req.to && r.status === "pending_review");
      if (dup) return { ok: true, row: demoDto(ctx, dup, true), replay: true };
    }
    const rec: DemoRecon = {
      id: randomUUID(),
      from: req.from,
      to: req.to,
      status: "pending_review",
      expected: { spend: req.expected_spend.trim(), impressions: req.expected_impressions, link_clicks: req.expected_link_clicks },
      actual: { spend: cmp.actual.spend, impressions: cmp.actual.impressions, link_clicks: cmp.actual.linkClicks },
      kind,
      rowCount: expectedRows?.length ?? 0,
      discrepancyCount: cmp.discrepancyCount,
      lines: cmp.lines,
      truncated: cmp.truncated,
      actualHash: cmp.actualHash,
      fileSha,
      createdBy: { id: ctx.user.id, name: ctx.user.name },
      createdAt: now,
      reviewedBy: null,
      reviewedAt: null,
      evidence: null,
      note: null,
    };
    st.reconciliations.push(rec);
    st.counter++;
    publishFixtureChange("source");
    return { ok: true, row: demoDto(ctx, rec, true), replay: false };
  },
  async review(ctx, id, req) {
    const st = await demoState(ctx.storeId);
    const rec = st.reconciliations.find((r) => r.id === id);
    if (!rec) return fail(404, "NOT_FOUND", "Rekonsiliasi tidak ditemukan.");
    if (rec.status !== "pending_review") return fail(409, "NOT_PENDING", `Rekonsiliasi sudah berstatus ${rec.status}.`);
    const problem = evidenceProblem(req.evidence_ref);
    if (problem) return fail(422, "EVIDENCE_INVALID", problem);
    if (req.decision === "matched") {
      if (rec.createdBy.id === ctx.user.id) return fail(409, "SAME_USER", "Pembuat tidak boleh menyatakan rekonsiliasinya sendiri cocok. Minta pengguna lain meninjau.");
      if (rec.discrepancyCount > 0) return fail(409, "HAS_DISCREPANCY", `Masih ada ${rec.discrepancyCount} selisih. Selisih yang belum selesai memblokir status cocok.`);
      if (appHash(await demoAppRows(ctx.storeId, rec.from, rec.to)) !== rec.actualHash) return fail(409, "DATA_CHANGED", "Angka aplikasi berubah sejak dibandingkan. Buat perbandingan baru.");
    }
    rec.status = req.decision;
    rec.reviewedBy = { id: ctx.user.id, name: ctx.user.name };
    rec.reviewedAt = getClock().now();
    rec.evidence = req.evidence_ref.trim();
    rec.note = req.note?.trim() || null;
    st.counter++;
    publishFixtureChange("source");
    return { ok: true, row: demoDto(ctx, rec, true) };
  },
};

// ───────────────────────── PostgreSQL ─────────────────────────

interface DbRow {
  id: string;
  account_ext: string;
  account_name: string;
  from: string;
  to: string;
  status: ReconStatus;
  currency: string;
  expected_spend: string;
  expected_impressions: string | null;
  expected_link_clicks: string | null;
  actual_spend: string;
  actual_impressions: string | null;
  actual_link_clicks: string | null;
  input_kind: "totals" | "csv";
  row_count: number;
  discrepancy_count: number;
  discrepancies: ReconLineDto[];
  actual_hash: string | null;
  created_by_id: string | null;
  created_by: string | null;
  created_at: Date;
  reviewed_by: string | null;
  reviewed_at: Date | null;
  evidence_ref: string | null;
  review_note: string | null;
  self_review: boolean;
}

const SELECT = `select r.id::text, a.account_ext, a.name as account_name, to_char(r.starts_on, 'YYYY-MM-DD') as "from", to_char(r.ends_on, 'YYYY-MM-DD') as "to",
       r.status, r.currency, r.expected_spend::text, r.expected_impressions::text, r.expected_link_clicks::text, r.actual_spend::text,
       r.actual_impressions::text, r.actual_link_clicks::text, r.input_kind, r.row_count, r.discrepancy_count, r.discrepancies, r.actual_hash,
       r.created_by::text as created_by_id, uc.display_name as created_by, r.created_at, ur.display_name as reviewed_by, r.reviewed_at, r.evidence_ref, r.review_note, r.self_review
  from ad_reconciliations r
  join ad_accounts a on a.id = r.account_id
  left join users uc on uc.id = r.created_by
  left join users ur on ur.id = r.reviewer_id`;
const STORE_SCOPE = `exists (select 1 from ad_store_links l where l.account_id = r.account_id and l.store_id = $1)`;

const num = (v: string | null): number | null => (v === null ? null : Number(v));

function pgDto(ctx: AuthContext, r: DbRow, current: boolean, sole = false): ReconRowDto {
  const mine = r.created_by_id !== null && r.created_by_id === ctx.user.id;
  const lines = (r.discrepancies ?? []).filter((x) => (x as { kind?: string }).kind === "total" || (x as { kind?: string }).kind === "ad_day");
  return {
    id: r.id,
    account_ext: r.account_ext,
    account_name: r.account_name,
    from: r.from,
    to: r.to,
    status: r.status,
    currency: r.currency,
    expected: { spend: String(Number(r.expected_spend)), impressions: num(r.expected_impressions) ?? 0, link_clicks: num(r.expected_link_clicks) ?? 0 },
    actual: { spend: String(Number(r.actual_spend)), impressions: num(r.actual_impressions), link_clicks: num(r.actual_link_clicks) },
    input_kind: r.input_kind,
    row_count: r.row_count,
    discrepancy_count: r.discrepancy_count,
    discrepancies: lines,
    truncated: r.discrepancy_count > lines.length,
    created_by: r.created_by,
    created_at: wibIso(r.created_at),
    reviewed_by: r.reviewed_by,
    reviewed_at: r.reviewed_at ? wibIso(r.reviewed_at) : null,
    evidence_ref: r.evidence_ref,
    review_note: r.review_note,
    created_by_me: mine,
    current,
    self_review_allowed: sole && mine && r.status === "pending_review",
    self_reviewed: r.self_review,
  };
}

async function pgAppRows(q: Parameters<typeof rows>[0], accountId: string, from: IsoDay, to: IsoDay): Promise<AppInsightRow[]> {
  const r = await rows<{ ad_ext: string; d: string; spend: string; impressions: string | null; link_clicks: string | null }>(
    q,
    `select a.ad_ext, to_char(i.report_date, 'YYYY-MM-DD') as d, i.spend::text, i.impressions::text, i.link_clicks::text
       from ad_insights i join ads a on a.id = i.ad_id
      where i.account_id = $1 and i.report_date between $2 and $3`,
    [accountId, from, to],
  );
  return r.map((x) => ({ adExt: x.ad_ext, date: x.d, spend: x.spend, impressions: num(x.impressions), linkClicks: num(x.link_clicks) }));
}

/**
 * true = `userId` satu-satunya pengguna aktif yang berhak meninjau rekonsiliasi akun iklan ini (di toko mana pun yang
 * tertaut). Dibaca setiap kali, sehingga pengguna keuangan kedua langsung mengembalikan aturan empat mata.
 */
async function soleReviewer(q: Parameters<typeof rows>[0], accountId: string, userId: string): Promise<boolean> {
  const links = await rows<{ user_id: string; store_id: string }>(
    q,
    `select distinct g.user_id::text, g.store_id::text from access_grants g join users u on u.id = g.user_id and u.active
       join ad_store_links l on l.store_id = g.store_id where l.account_id = $1`,
    [accountId],
  );
  const eligible = new Set<string>();
  for (const l of links) {
    const access = await loadAccess(q, l.user_id);
    const restricted = !access.some((a) => a.storeUuid === l.store_id && a.scope === "store");
    if (effectivePermissions(storeRoles(access, l.store_id), restricted).includes("ads.reconcile.review")) eligible.add(l.user_id);
  }
  return eligible.size === 1 && eligible.has(userId);
}

async function pgAccounts(storeUuid: string): Promise<(ReconAccount & { id: string })[]> {
  return rows(
    getPool(),
    `select a.id::text, a.account_ext, a.name, a.currency, a.timezone_name from ad_accounts a
      where exists (select 1 from ad_store_links l where l.account_id = a.id and l.store_id = $1) order by a.account_ext`,
    [storeUuid],
  );
}

const pgStore: ReconStore = {
  async list(ctx) {
    const storeUuid = ctx.storeUuid!;
    const now = getClock().now();
    const accounts = await pgAccounts(storeUuid);
    const list = await rows<DbRow>(getPool(), `${SELECT} where ${STORE_SCOPE} order by r.ends_on desc, r.created_at desc limit 30`, [storeUuid]);
    const idOf = new Map(accounts.map((a) => [a.account_ext, a.id]));
    const sole = new Map<string, boolean>();
    for (const a of accounts) sole.set(a.account_ext, await soleReviewer(getPool(), a.id, ctx.user.id));
    const out: ReconRowDto[] = [];
    for (const r of list) {
      const accId = idOf.get(r.account_ext);
      const current = r.status !== "mismatch" && accId && r.actual_hash ? appHash(await pgAppRows(getPool(), accId, r.from, r.to)) === r.actual_hash : true;
      out.push(pgDto(ctx, r, current, sole.get(r.account_ext)));
    }
    const tz = accounts[0]?.timezone_name ?? "Asia/Jakarta";
    return {
      accounts: accounts.map((a) => ({ account_ext: a.account_ext, name: a.name, currency: a.currency, timezone_name: a.timezone_name })),
      default_range: defaultReconRange(localDate(tz, now)),
      reconciliations: out,
      summary: await this.summary(ctx),
      sole_reviewer: accounts.length > 0 && accounts.every((a) => sole.get(a.account_ext)),
    };
  },
  async summary(ctx) {
    const storeUuid = ctx.storeUuid!;
    const now = getClock().now();
    const accounts = await pgAccounts(storeUuid);
    const per: (LatestPerAccount | null)[] = [];
    for (const a of accounts) {
      const r = await maybeOne<DbRow>(getPool(), `${SELECT} where r.account_id = $2 and ${STORE_SCOPE} order by r.ends_on desc, r.created_at desc limit 1`, [storeUuid, a.id]);
      if (!r) {
        per.push(null);
        continue;
      }
      const changed = r.actual_hash ? appHash(await pgAppRows(getPool(), a.id, r.from, r.to)) !== r.actual_hash : false;
      per.push({ status: r.status, from: r.from, to: r.to, reviewedAt: r.reviewed_at ? wibIso(r.reviewed_at) : null, discrepancyCount: r.discrepancy_count, dataChanged: changed });
    }
    return summarizeRecon(per, localDate(accounts[0]?.timezone_name ?? "Asia/Jakarta", now));
  },
  async create(ctx, req) {
    const storeUuid = ctx.storeUuid!;
    const acc = (await pgAccounts(storeUuid)).find((a) => a.account_ext === req.account_ext);
    if (!acc) return fail(404, "NOT_FOUND", "Akun iklan tidak ditemukan pada toko ini.");
    const now = getClock().now();
    const app = await pgAppRows(getPool(), acc.id, req.from, req.to);
    const prep = prepareRecon(req, acc, app, localDate(acc.timezone_name, now));
    if (!prep.ok) return prep;
    const { cmp, kind, fileSha, expectedRows } = prep.value;
    const sole = await soleReviewer(getPool(), acc.id, ctx.user.id);
    return withTx(async (tx) => {
      if (fileSha) {
        const dup = await maybeOne<{ id: string }>(
          tx,
          "select id::text from ad_reconciliations where account_id = $1 and file_sha256 = $2 and starts_on = $3 and ends_on = $4 and status = 'pending_review'",
          [acc.id, fileSha, req.from, req.to],
        );
        if (dup) return { ok: true as const, row: pgDto(ctx, (await maybeOne<DbRow>(tx, `${SELECT} where r.id = $1`, [dup.id]))!, true, sole), replay: true };
      }
      const id = randomUUID();
      await tx.query(
        `insert into ad_reconciliations (id, account_id, source_run_id, starts_on, ends_on, currency, expected_spend, actual_spend, discrepancies, status, created_by,
            expected_impressions, expected_link_clicks, actual_impressions, actual_link_clicks, actual_hash, input_kind, file_sha256, row_count, discrepancy_count)
         values ($1, $2, (select source_run_id from ad_sync_windows where account_id = $2 and report_kind = 'daily' and status = 'published' order by completed_at desc limit 1),
                 $3, $4, $5, $6, $7, $8::jsonb, 'pending_review', $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)`,
        [
          id, acc.id, req.from, req.to, acc.currency, req.expected_spend.trim(), cmp.actual.spend, JSON.stringify(cmp.lines), ctx.user.id,
          req.expected_impressions, req.expected_link_clicks, cmp.actual.impressions, cmp.actual.linkClicks, cmp.actualHash, kind, fileSha, expectedRows?.length ?? 0, cmp.discrepancyCount,
        ],
      );
      await audit(tx, { action: "ad_reconciliation.create", entity: "ad_reconciliation", entityId: id, storeUuid, actorId: ctx.user.id, after: { account: acc.account_ext, from: req.from, to: req.to, discrepancies: cmp.discrepancyCount, kind } });
      await appendOutbox(tx, storeUuid, "source", null);
      return { ok: true as const, row: pgDto(ctx, (await maybeOne<DbRow>(tx, `${SELECT} where r.id = $1`, [id]))!, true, sole), replay: false };
    });
  },
  async review(ctx, id, req) {
    const storeUuid = ctx.storeUuid!;
    if (!/^[0-9a-f-]{36}$/.test(id)) return fail(422, "VALIDATION", "ID rekonsiliasi tidak valid.");
    const problem = evidenceProblem(req.evidence_ref);
    if (problem) return fail(422, "EVIDENCE_INVALID", problem);
    return withTx(async (tx) => {
      const r = await maybeOne<DbRow & { account_id: string }>(
        tx,
        `${SELECT.replace("select r.id::text,", "select r.account_id::text, r.id::text,")} where r.id = $2 and ${STORE_SCOPE} for update of r`,
        [storeUuid, id],
      );
      if (!r) return fail(404, "NOT_FOUND", "Rekonsiliasi tidak ditemukan.");
      if (r.status !== "pending_review") return fail(409, "NOT_PENDING", `Rekonsiliasi sudah berstatus ${r.status}.`);
      let selfReview = false;
      if (req.decision === "matched") {
        selfReview = r.created_by_id === ctx.user.id;
        if (selfReview && !(await soleReviewer(tx, r.account_id, ctx.user.id))) return fail(409, "SAME_USER", "Pembuat tidak boleh menyatakan rekonsiliasinya sendiri cocok. Minta pengguna lain meninjau.");
        if (r.discrepancy_count > 0) return fail(409, "HAS_DISCREPANCY", `Masih ada ${r.discrepancy_count} selisih. Selisih yang belum selesai memblokir status cocok.`);
        if (r.actual_hash && appHash(await pgAppRows(tx, r.account_id, r.from, r.to)) !== r.actual_hash) return fail(409, "DATA_CHANGED", "Angka aplikasi berubah sejak dibandingkan. Buat perbandingan baru.");
        // Operator tunggal: kode MFA baru, diperiksa terakhir agar tidak terpakai pada permintaan yang tetap ditolak.
        if (selfReview) {
          if (!req.mfa_code) return fail(422, "MFA_CONFIRM_REQUIRED", "Anda meninjau perbandingan buatan sendiri. Masukkan kode authenticator untuk konfirmasi.");
          const m = await confirmMfaCode(tx, ctx, req.mfa_code);
          if (!m.ok) return m.retryAfter !== null ? fail(429, "TOO_MANY_ATTEMPTS", "Terlalu banyak percobaan kode. Coba lagi nanti.") : fail(422, "INVALID_CODE", "Kode salah atau sudah dipakai. Tunggu kode berikutnya.");
        }
      }
      await tx.query("update ad_reconciliations set status = $2, reviewer_id = $3, reviewed_at = $4, evidence_ref = $5, review_note = $6, self_review = $7 where id = $1", [id, req.decision, ctx.user.id, getClock().now(), req.evidence_ref.trim(), req.note?.trim() || null, selfReview]);
      await audit(tx, { action: `ad_reconciliation.${req.decision}`, entity: "ad_reconciliation", entityId: id, storeUuid, actorId: ctx.user.id, after: { status: req.decision, discrepancies: r.discrepancy_count, evidence: req.evidence_ref.trim(), ...(selfReview ? { self_review: true } : {}) } });
      await appendOutbox(tx, storeUuid, "source", null);
      return { ok: true as const, row: pgDto(ctx, (await maybeOne<DbRow>(tx, `${SELECT} where r.id = $1`, [id]))!, true) };
    });
  },
};

/** Hanya demo: kosongkan rekonsiliasi toko simulasi. */
export async function resetReconDemo(storeId: string): Promise<void> {
  const st = await demoState(storeId);
  if (st.reconciliations.length === 0) return;
  st.reconciliations = [];
  st.counter++;
  publishFixtureChange("source");
}

export const getReconStore = (ctx: AuthContext): ReconStore => (ctx.storeUuid ? pgStore : demoStore);
