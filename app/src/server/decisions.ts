import { z } from "zod";
import { adApiId, parseAdId } from "@/domain/ads";
import { toWibIso, isIsoDate } from "@/domain/metrics";
import type { DecisionResponse } from "@/types/api";
import { errorJson, json, type AuthContext } from "./auth";
import { buildEnvelope, DEFAULT_FILTERS, getClock, loadContext } from "./dataset";
import { addDecision, hashPayload, idemKey, rememberIdem } from "./demo-state";
import { metaHold } from "./meta-hold";
import { parseBody, unprocessable } from "./params";

const reviewAt = z.string().refine((s) => isIsoDate(s) || (/^\d{4}-\d{2}-\d{2}T/.test(s) && !Number.isNaN(Date.parse(s))), "review_at harus YYYY-MM-DD atau waktu ISO");

const schema = z.object({
  ad_id: z.string().regex(/^AD-\d{3}$/, "ad_id harus berformat AD-001"),
  choice: z.enum(["approve", "reject", "defer"]),
  reason: z.string().trim().min(3, "alasan minimal 3 karakter").max(300, "alasan maksimal 300 karakter"),
  review_at: reviewAt.optional(),
});

const KEY_RE = /^[A-Za-z0-9._:-]{8,128}$/;

/** Catatan keputusan internal. Tidak mengubah iklan di Meta. Sama kunci + payload → hasil sama; payload beda → 409. */
export async function postDecision(ctx: AuthContext, req: Request): Promise<Response> {
  const key = req.headers.get("idempotency-key");
  if (!key || !KEY_RE.test(key)) {
    return unprocessable("Header Idempotency-Key wajib diisi (8–128 karakter huruf, angka, . _ : -).", "IDEMPOTENCY_KEY_REQUIRED");
  }
  const body = await parseBody(req, schema);
  if (!body.ok) return body.response;
  const v = body.value;
  const { ds, st } = await loadContext(ctx);
  const index = parseAdId(v.ad_id);
  if (index === null || !ds.ads[index]) return unprocessable("Iklan tidak dikenal.", "UNKNOWN_AD");

  const k = idemKey("decisions", ctx.user.id, ctx.storeId, key);
  const hash = hashPayload({ ad_id: v.ad_id, choice: v.choice, reason: v.reason, review_at: v.review_at ?? null });
  const prior = st.idempotency.get(k);
  if (prior) {
    if (prior.hash !== hash) return errorJson(409, "IDEMPOTENCY_CONFLICT", "Idempotency-Key sudah dipakai dengan isi yang berbeda.");
    return json(prior.body, { status: prior.status, headers: { "Idempotent-Replay": "true" } });
  }
  if (metaHold(ds, st).held) return errorJson(409, "RECOMMENDATIONS_HELD", "Data Meta tertunda. Keputusan iklan ditahan sampai sinkronisasi selesai.");

  const rec = addDecision(st, {
    ad_id: adApiId(index),
    choice: v.choice,
    reason: v.reason,
    review_at: v.review_at ?? null,
    decided_by: ctx.user.name,
    decided_at: toWibIso(getClock().now()),
  });
  const res: DecisionResponse = { ...buildEnvelope(ctx, ds, st, DEFAULT_FILTERS), decision: rec };
  rememberIdem(st, k, { hash, status: 201, body: res });
  return json(res, { status: 201 });
}
