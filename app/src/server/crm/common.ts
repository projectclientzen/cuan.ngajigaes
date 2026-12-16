import { z } from "zod";
import { contactLabel, identityFor, type ContactIdentity } from "@/domain/orders";
import { ctxCan, json, type AuthContext } from "@/server/auth";
import { getEnv } from "@/server/env";
import { getPool } from "@/server/db/pool";
import { pgCode, type Queryable } from "@/server/db/tx";
import { zodMessage } from "@/server/params";

/** Galat bisnis CRM dengan status HTTP. `extra` ikut ke tubuh respons (mis. revisi saat 409). Tanpa PII. */
export class CrmError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "CrmError";
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (s: unknown): s is string => typeof s === "string" && UUID.test(s);

export function parseId(s: string, what = "data"): string {
  if (!isUuid(s)) throw new CrmError(404, "NOT_FOUND", `${what} tidak ditemukan.`);
  return s;
}

/** CRM memakai PostgreSQL (APP_MODE test/live). Mode demo tidak punya basis data, jadi fitur ini belum tersedia di sana. */
export function requireStoreUuid(ctx: AuthContext): string {
  if (!ctx.storeUuid) {
    throw new CrmError(503, "CRM_NEEDS_DATABASE", "Fitur CRM dan pipeline membutuhkan basis data uji. Jalankan dengan APP_MODE=test dan DATABASE_URL (npm run db:up).");
  }
  return ctx.storeUuid;
}

/** Akun yang dibatasi produk saja (bukan PIC) tidak memperoleh daftar kontak maupun alur (butuh cakupan toko atau PIC). */
export function requireContactScope(ctx: AuthContext): { assignedOnly: boolean } {
  if (ctx.grants.products !== null && !ctx.grants.assignedOnly) {
    throw new CrmError(403, "FORBIDDEN", "Akun Anda dibatasi pada produk tertentu dan tidak dapat membuka kontak.");
  }
  return { assignedOnly: ctx.grants.assignedOnly };
}

export const identityOfCtx = (ctx: AuthContext): ContactIdentity =>
  identityFor({ full: ctxCan(ctx, "orders.contact.read"), masked: ctxCan(ctx, "orders.contact.masked") });

export function labelName(ctx: AuthContext, name: string): string | null {
  return contactLabel(name, identityOfCtx(ctx));
}

export function initialsOf(label: string | null): string {
  if (!label) return "?";
  const parts = label.replace(/\*/g, "").trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "?") + (parts[1]?.[0] ?? "")).toUpperCase();
}

export const money = (v: string | number | null | undefined): string => String(v ?? "0");

/** Baca dan validasi body JSON; 422 bila tidak sah. */
export async function body<S extends z.ZodType>(req: Request, schema: S): Promise<z.output<S>> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new CrmError(422, "INVALID_JSON", "Body harus berupa JSON yang valid.");
  }
  const r = schema.safeParse(raw);
  if (!r.success) throw new CrmError(422, "VALIDATION", zodMessage(r.error));
  return r.data;
}

export function query<S extends z.ZodType>(req: Request, schema: S): z.output<S> {
  const o: Record<string, string> = {};
  for (const [k, v] of new URL(req.url).searchParams) if (v !== "") o[k] = v;
  const r = schema.safeParse(o);
  if (!r.success) throw new CrmError(422, "VALIDATION", zodMessage(r.error));
  return r.data;
}

/** Bungkus handler: ubah CrmError ke respons berstatus, dan jangan membocorkan galat internal. */
export async function handle(fn: () => Promise<Response | unknown>): Promise<Response> {
  try {
    const out = await fn();
    return out instanceof Response ? out : json(out);
  } catch (e) {
    if (e instanceof CrmError) return json({ error: { code: e.code, message: e.message, ...e.extra } }, { status: e.status });
    // Pelanggaran integritas basis data yang lolos dari pemeriksaan aplikasi: jangan bocorkan detail.
    const code = pgCode(e);
    if (code === "23505") return json({ error: { code: "CONFLICT", message: "Data yang sama sudah ada." } }, { status: 409 });
    if (code === "55000" || code === "23514" || code === "23503") {
      return json({ error: { code: "INTEGRITY", message: "Perubahan ditolak oleh aturan integritas data." } }, { status: 422 });
    }
    console.error("[crm] galat tak terduga:", e instanceof Error ? e.message : "galat");
    return json({ error: { code: "INTERNAL", message: "Terjadi gangguan. Coba lagi." } }, { status: 500 });
  }
}

/** Pool bila tersedia. Dipisahkan agar tes dapat menyuntikkan pool. */
export const db = () => getPool();

/** Jam CRM: nyata di live; di demo/test boleh memakai jam virtual toko (tabel crm_clock) untuk uji dan demo. */
export async function crmNow(storeUuid: string, q: Queryable = getPool()): Promise<Date> {
  if (getEnv().mode === "live") return new Date();
  const r = await q.query<{ virtual_now: Date }>("select virtual_now from crm_clock where store_id = $1", [storeUuid]);
  return r.rows[0]?.virtual_now ?? new Date();
}
