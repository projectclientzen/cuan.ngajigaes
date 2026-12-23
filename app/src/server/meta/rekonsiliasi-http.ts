// API internal rekonsiliasi Meta 7 hari (A1). Daftar, buat dan tinjau. Izin diperiksa di rute; MFA segar untuk tinjau.
import { z } from "zod";
import type { ReconListResponse } from "@/types/api";
import { ctxCan, errorJson, json, type AuthContext } from "../auth";
import { buildEnvelope, loadContext } from "../dataset";
import { parseBody } from "../params";
import { getReconStore } from "./rekonsiliasi";

const createSchema = z.object({
  account_ext: z.string().regex(/^\d+$/, "account_ext harus digit tanpa awalan act_"),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "from harus YYYY-MM-DD"),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "to harus YYYY-MM-DD"),
  expected_spend: z.string().trim().regex(/^\d{1,16}(\.\d{1,4})?$/, "belanja harus angka desimal tanpa pemisah ribuan"),
  expected_impressions: z.number().int().min(0).max(9_000_000_000_000),
  expected_link_clicks: z.number().int().min(0).max(9_000_000_000_000),
  csv: z.string().max(1_000_000).optional(),
  file_name: z.string().trim().max(120).optional(),
});

const reviewSchema = z.object({
  decision: z.enum(["matched", "mismatch"]),
  evidence_ref: z.string().trim().min(3).max(200),
  note: z.string().trim().max(300).optional(),
  mfa_code: z.string().trim().min(6).max(32).optional(),
});

export async function listReconciliations(ctx: AuthContext): Promise<Response> {
  const { ds, st } = await loadContext(ctx);
  const list = await getReconStore(ctx).list(ctx);
  const body: ReconListResponse = {
    ...buildEnvelope(ctx, ds, st, { from: list.default_range.from, to: list.default_range.to }),
    accounts: list.accounts,
    default_range: list.default_range,
    reconciliations: list.reconciliations,
    summary: list.summary,
    can_create: ctxCan(ctx, "ads.reconcile"),
    can_review: ctxCan(ctx, "ads.reconcile.review"),
    sole_reviewer: list.sole_reviewer ?? false,
  };
  return json(body);
}

export async function postReconciliation(ctx: AuthContext, req: Request): Promise<Response> {
  const body = await parseBody(req, createSchema);
  if (!body.ok) return body.response;
  const r = await getReconStore(ctx).create(ctx, body.value);
  if (!r.ok) return errorJson(r.status, r.code, r.message);
  return json({ reconciliation: r.row, replay: r.replay }, { status: r.replay ? 200 : 201 });
}

export async function reviewReconciliation(ctx: AuthContext, id: string, req: Request): Promise<Response> {
  const body = await parseBody(req, reviewSchema);
  if (!body.ok) return body.response;
  const r = await getReconStore(ctx).review(ctx, id, body.value);
  if (!r.ok) return errorJson(r.status, r.code, r.message);
  return json({ reconciliation: r.row });
}
