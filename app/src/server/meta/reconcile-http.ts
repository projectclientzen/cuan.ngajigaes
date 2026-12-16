// Handler HTTP rekonsiliasi Meta (H02). Izin diperiksa di rute; di sini validasi body, panggil sumber, petakan hasil.
import { errorJson, json, type AuthContext } from "../auth";
import { parseBody } from "../params";
import { getMetaReconciliationSource, reconcileRequestSchema } from "./reconcile";

const notAvailable = () => errorJson(409, "NOT_AVAILABLE", "Rekonsiliasi Meta butuh basis data (mode test atau live).");

/** Tulis hasil perbandingan Ads Manager (expected_spend) terhadap angka aplikasi. */
export async function postReconcile(ctx: AuthContext, req: Request): Promise<Response> {
  if (!ctx.storeUuid) return notAvailable();
  const body = await parseBody(req, reconcileRequestSchema);
  if (!body.ok) return body.response;
  const r = await getMetaReconciliationSource().create(ctx, body.value);
  if (r.ok) return json({ reconciliation: r.row, created: r.created }, { status: r.created ? 201 : 200 });
  if (r.code === "ACCOUNT_NOT_FOUND") return errorJson(404, "NOT_FOUND", r.message);
  if (r.code === "NOT_FOUND") return errorJson(404, "NOT_FOUND", r.message);
  if (r.code === "NOT_PENDING") return errorJson(409, "NOT_PENDING", r.message);
  if (r.code === "UNEXPLAINED_MISMATCH") return errorJson(422, "UNEXPLAINED_MISMATCH", r.message);
  return errorJson(422, "OUT_OF_SCOPE", r.message);
}
