import { defaultPeriod } from "@/domain/metrics";
// API internal impor CSV cadangan (Meta). Hanya mode test/live (butuh PostgreSQL). Dua langkah dengan persetujuan pemilik.
import { z } from "zod";
import type { AdCsvImportsResponse } from "@/types/api";
import { ctxCan, errorJson, json, type AuthContext } from "../auth";
import { buildEnvelope, loadContext } from "../dataset";
import { getPool } from "../db/pool";
import { maybeOne, rows } from "../db/tx";
import { getEnv } from "../env";
import { parseBody } from "../params";
import { approveCsvImport, requestCsvImport } from "./csv-import";

const requestSchema = z.object({
  account_ext: z.string().regex(/^\d+$/, "account_ext harus digit tanpa awalan act_"),
  csv: z.string().min(10).max(1_000_000),
  reason: z.string().trim().min(3, "alasan minimal 3 karakter").max(300),
  file_name: z.string().trim().min(1).max(120),
});

const notAvailable = () => errorJson(409, "NOT_AVAILABLE", "Impor CSV butuh basis data (mode test atau live).");

/** Ajukan impor. Belum mengubah angka laporan; menunggu persetujuan pemilik. */
export async function postCsvImport(ctx: AuthContext, req: Request): Promise<Response> {
  if (getEnv().mode === "demo" || !ctx.storeUuid) return notAvailable();
  const body = await parseBody(req, requestSchema);
  if (!body.ok) return body.response;
  const pool = getPool();
  const acc = await maybeOne<{ id: string }>(
    pool,
    `select a.id::text from ad_accounts a where a.account_ext = $1 and exists (select 1 from ad_store_links l where l.account_id = a.id and l.store_id = $2)`,
    [body.value.account_ext, ctx.storeUuid],
  );
  if (!acc) return errorJson(404, "NOT_FOUND", "Akun iklan tidak ditemukan pada toko ini.");
  const r = await requestCsvImport(pool, {
    storeUuid: ctx.storeUuid, accountId: acc.id, csv: body.value.csv, reason: body.value.reason,
    fileName: body.value.file_name, requestedBy: ctx.user.id, now: new Date(),
  });
  if (!r.ok) return errorJson(422, r.code, r.errors.join(" "));
  return json({ source_id: r.sourceId, rows: r.rows, range: r.range, status: "pending_approval", replay: r.replay }, { status: r.replay ? 200 : 201 });
}

/** Setujui impor (pemilik, MFA segar). Pemohon tidak boleh menyetujui impornya sendiri. */
export async function approveImport(ctx: AuthContext, id: string): Promise<Response> {
  if (getEnv().mode === "demo" || !ctx.storeUuid) return notAvailable();
  if (!/^[0-9a-f-]{36}$/.test(id)) return errorJson(422, "VALIDATION", "ID sumber tidak valid.");
  const r = await approveCsvImport(getPool(), { storeUuid: ctx.storeUuid, sourceId: id, approverId: ctx.user.id, now: new Date() });
  if (!r.ok) return errorJson(r.code === "NOT_FOUND" ? 404 : 409, r.code, r.message);
  return json({ source_id: id, rows: r.rows, status: "active", replay: r.replay });
}

/** Daftar akun iklan toko dan riwayat impor CSV (tanpa isi berkas). Hanya mode test/live. */
export async function listImports(ctx: AuthContext): Promise<Response> {
  if (getEnv().mode === "demo" || !ctx.storeUuid) return notAvailable();
  const pool = getPool();
  const [accounts, imports, { ds, st }] = await Promise.all([
    rows<{ account_ext: string; name: string; currency: string; timezone_name: string }>(
      pool,
      `select a.account_ext, a.name, a.currency, a.timezone_name from ad_accounts a
        where exists (select 1 from ad_store_links l where l.account_id = a.id and l.store_id = $1) order by a.account_ext`,
      [ctx.storeUuid],
    ),
    rows<{
      id: string; evidence_ref: string; account_ext: string; starts_on: string; ends_on: string; row_count: number; status: "pending_approval" | "active" | "superseded" | "rejected";
      reason: string; requested_by: string | null; requested_id: string | null; approved_by: string | null; created_at: Date; approved_at: Date | null;
    }>(
      pool,
      `select s.id::text, s.evidence_ref, a.account_ext, to_char(s.starts_on, 'YYYY-MM-DD') as starts_on, to_char(s.ends_on, 'YYYY-MM-DD') as ends_on,
              s.row_count, s.status, s.reason, ur.display_name as requested_by, s.requested_by::text as requested_id, ua.display_name as approved_by,
              s.created_at, s.approved_at
         from ad_sources s
         join ad_accounts a on a.id = s.account_id
         left join users ur on ur.id = s.requested_by
         left join users ua on ua.id = s.approved_by
        where s.source_kind = 'csv_recovery'
          and exists (select 1 from ad_store_links l where l.account_id = s.account_id and l.store_id = $1)
        order by s.created_at desc, s.id limit 50`,
      [ctx.storeUuid],
    ),
    loadContext(ctx),
  ]);
  const wib = (d: Date) => new Date(d.getTime() + 7 * 3_600_000).toISOString().slice(0, 19) + "+07:00";
  const body: AdCsvImportsResponse = {
    ...buildEnvelope(ctx, ds, st, defaultPeriod()),
    accounts,
    imports: imports.map((x) => ({
      id: x.id,
      file_name: x.evidence_ref.split("#")[0]!,
      account_ext: x.account_ext,
      starts_on: x.starts_on,
      ends_on: x.ends_on,
      rows: x.row_count,
      status: x.status,
      reason: x.reason,
      requested_by: x.requested_by,
      approved_by: x.approved_by,
      created_at: wib(x.created_at),
      approved_at: x.approved_at ? wib(x.approved_at) : null,
      requested_by_me: x.requested_id !== null && x.requested_id === ctx.user.id,
    })),
    can_request: ctxCan(ctx, "decisions.write"),
    can_approve: ctxCan(ctx, "settings.write"),
  };
  return json(body);
}
