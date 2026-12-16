// API internal impor CSV cadangan (Meta). Hanya mode test/live (butuh PostgreSQL). Dua langkah dengan persetujuan pemilik.
import { z } from "zod";
import { errorJson, json, type AuthContext } from "../auth";
import { getPool } from "../db/pool";
import { maybeOne } from "../db/tx";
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
