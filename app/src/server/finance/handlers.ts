// Handler API keuangan. Izin sudah diperiksa di rute; di sini validasi input, panggil sumber dan petakan hasil.
import { z } from "zod";
import { isExpenseCategory, VARIABLE_CATEGORIES, OPERATING_CATEGORIES } from "@/domain/finance";
import { isIsoDate, wibDate, type ResolvedPeriod } from "@/domain/metrics";
import { auditBestEffort } from "../audit";
import { ctxCan, errorJson, json, type AuthContext } from "../auth";
import { getClock } from "../dataset";
import { parseBody, parsePeriod, queryObject, unprocessable, zodMessage } from "../params";
import { buildCosts, buildExpenses, buildFinance, buildFunds, toExpense } from "./report";
import { getFinanceSource } from "./source";

const MAX_RUPIAH = 9_999_999_999_999;
const rupiah = z
  .union([z.number(), z.string().regex(/^\d{1,13}$/, "harus bilangan bulat rupiah")])
  .transform((v) => Number(v))
  .pipe(z.number().int("harus bilangan bulat").min(0, "tidak boleh negatif").max(MAX_RUPIAH, "terlalu besar"));

const text = (max: number) => z.string().trim().min(1).max(max);

/** Tanggal bisnis valid, tidak di masa depan menurut jam bisnis (WIB) dan tidak sebelum 2020. */
const bookedOn = z
  .string()
  .refine(isIsoDate, "tanggal harus berformat YYYY-MM-DD yang valid")
  .refine((d) => d >= "2020-01-01", "tanggal terlalu lama")
  .superRefine((d, ctx) => {
    if (d > wibDate(getClock().now())) ctx.addIssue({ code: "custom", message: "tanggal tidak boleh di masa depan" });
  });

const expenseSchema = z
  .object({
    category: z.string().refine(isExpenseCategory, `kategori harus salah satu dari ${[...VARIABLE_CATEGORIES, ...OPERATING_CATEGORIES].join(", ")}`),
    amount: rupiah,
    booked_on: bookedOn,
    external_ref: text(80).optional(),
    evidence_ref: text(200).optional(),
    note: text(200).optional(),
  })
  .refine((v) => v.external_ref !== undefined || v.evidence_ref !== undefined, { message: "isi referensi atau bukti biaya", path: ["external_ref"] });

const forbiddenWrite = () => errorJson(403, "FORBIDDEN", "Anda tidak memiliki akses ke data ini.");

/** Tulis keuangan butuh izin tulis dan baca (akun terbatas produk kehilangan finance.read). */
export const canWriteFinance = (ctx: AuthContext): boolean => ctxCan(ctx, "finance.write") && ctxCan(ctx, "finance.read");

export async function getFinance(ctx: AuthContext, req: Request): Promise<Response> {
  const p = parsePeriod(queryObject(new URL(req.url).searchParams));
  if (!p.ok) return p.response;
  return json(await buildFinance(ctx, p.value));
}

export async function getFunds(ctx: AuthContext, req: Request): Promise<Response> {
  const p = parsePeriod(queryObject(new URL(req.url).searchParams));
  if (!p.ok) return p.response;
  return json(await buildFunds(ctx, p.value));
}

const listSchema = z.object({
  kelas: z.enum(["variable", "operating"]).optional(),
  cursor: z.string().regex(/^\d{1,9}$/, "cursor tidak valid").optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export async function getExpenses(ctx: AuthContext, req: Request): Promise<Response> {
  const input = queryObject(new URL(req.url).searchParams);
  const p = parsePeriod({ ...input, compare: "none" });
  if (!p.ok) return p.response;
  const l = listSchema.safeParse(input);
  if (!l.success) return unprocessable(zodMessage(l.error));
  return json(
    await buildExpenses(ctx, { from: p.value.from, to: p.value.to, costClass: l.data.kelas ?? null, offset: Number(l.data.cursor ?? 0), limit: l.data.limit }),
  );
}

export async function postExpense(ctx: AuthContext, req: Request): Promise<Response> {
  if (!canWriteFinance(ctx)) return forbiddenWrite();
  const body = await parseBody(req, expenseSchema);
  if (!body.ok) return body.response;
  const v = body.value;
  const r = await getFinanceSource().createExpense(ctx, {
    category: v.category as never,
    amount: v.amount,
    booked_on: v.booked_on,
    external_ref: v.external_ref ?? null,
    evidence_ref: v.evidence_ref ?? null,
    note: v.note ?? null,
  });
  if (!r.ok) return errorJson(409, "DUPLICATE_REF", "Referensi biaya ini sudah dipakai untuk biaya lain. Satu biaya hanya dicatat sekali.");
  await auditBestEffort({
    action: "finance.expense.create",
    entity: "expense",
    entityId: r.row.id,
    storeUuid: ctx.storeUuid,
    actorId: ctx.storeUuid ? ctx.user.id : null,
    after: { category: v.category, amount: v.amount, booked_on: v.booked_on },
  });
  return json({ expense: toExpense(r.row), created: r.created }, { status: r.created ? 201 : 200 });
}

const voidSchema = z.object({ reason: text(200).pipe(z.string().min(3, "alasan minimal 3 karakter")) });

export async function postVoidExpense(ctx: AuthContext, id: string, req: Request): Promise<Response> {
  if (!canWriteFinance(ctx)) return forbiddenWrite();
  const body = await parseBody(req, voidSchema);
  if (!body.ok) return body.response;
  const r = await getFinanceSource().voidExpense(ctx, id, body.value.reason);
  if (r === "not_found") return errorJson(404, "NOT_FOUND", "Biaya tidak ditemukan.");
  if (r === "already_voided") return errorJson(409, "ALREADY_VOIDED", "Biaya ini sudah dibatalkan.");
  return json({ id, voided: true });
}

export async function getCosts(ctx: AuthContext): Promise<Response> {
  return json(await buildCosts(ctx));
}

const costSchema = z
  .object({
    product_id: text(64),
    unit_cost: rupiah,
    effective_on: z.string().refine(isIsoDate, "tanggal harus berformat YYYY-MM-DD yang valid"),
    zero_confirmed: z.boolean().default(false),
    reason: z.string().trim().min(3, "alasan minimal 3 karakter").max(200),
  })
  .superRefine((v, c) => {
    if (v.unit_cost === 0 && !v.zero_confirmed) c.addIssue({ code: "custom", path: ["unit_cost"], message: "HPP nol harus dikonfirmasi eksplisit" });
    if (v.unit_cost > 0 && v.zero_confirmed) c.addIssue({ code: "custom", path: ["zero_confirmed"], message: "konfirmasi nol hanya untuk HPP Rp0" });
  });

export async function postCost(ctx: AuthContext, req: Request): Promise<Response> {
  if (!canWriteFinance(ctx)) return forbiddenWrite();
  const body = await parseBody(req, costSchema);
  if (!body.ok) return body.response;
  const r = await getFinanceSource().addCost(ctx, body.value);
  if (!r.ok) {
    if (r.code === "READ_ONLY") return errorJson(409, "READ_ONLY", "HPP pada data simulasi tidak dapat diubah.");
    if (r.code === "PRODUCT_NOT_FOUND") return errorJson(404, "NOT_FOUND", "Produk tidak ditemukan di toko ini.");
    return errorJson(409, "DUPLICATE_VERSION", "Sudah ada HPP dengan tanggal berlaku yang sama untuk produk ini.");
  }
  return json({ version: { ...r.version, unit_cost: String(r.version.unit_cost) } }, { status: 201 });
}

const reconcileSchema = z.object({
  outcome: z.enum(["matched", "difference_explained", "difference_open"]),
  reason: z.string().trim().min(3, "alasan minimal 3 karakter").max(500),
  evidence_ref: text(200).optional(),
});

export async function postReconcile(ctx: AuthContext, id: string, req: Request): Promise<Response> {
  if (!canWriteFinance(ctx)) return forbiddenWrite();
  const body = await parseBody(req, reconcileSchema);
  if (!body.ok) return body.response;
  const r = await getFinanceSource().reconcile(ctx, id, { outcome: body.value.outcome, reason: body.value.reason, evidence_ref: body.value.evidence_ref ?? null });
  if (r.ok) return json({ id, difference: String(r.difference) }, { status: 201 });
  if (r.code === "NOT_FOUND") return errorJson(404, "NOT_FOUND", "Pencairan tidak ditemukan.");
  if (r.code === "NOT_RECEIVED") return errorJson(422, "NOT_RECEIVED", "Pencairan belum tercatat masuk bank, belum bisa direkonsiliasi.");
  return errorJson(422, "OUTCOME_MISMATCH", r.difference === 0 ? "Tidak ada selisih: pilih hasil “cocok”." : `Ada selisih Rp${r.difference}: pilih hasil dengan penjelasan.`);
}

export type { ResolvedPeriod };
