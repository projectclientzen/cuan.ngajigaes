import { z } from "zod";
import { adApiId, parseAdId } from "@/domain/ads";
import { toWibIso, isIsoDate } from "@/domain/metrics";
import type { DecisionResponse } from "@/types/api";
import { errorJson, json, type AuthContext } from "./auth";
import { buildEnvelope, DEFAULT_FILTERS, getClock, loadContext } from "./dataset";
import { hashPayload } from "./demo-state";
import { metaHold } from "./meta-hold";
import { parseBody, unprocessable } from "./params";
import { computeSuggestions } from "./saran";
import { getDecisionStore } from "./saran-keputusan";
import { getProdukStore } from "./produk/store";

const reviewAt = z.string().refine((s) => isIsoDate(s) || (/^\d{4}-\d{2}-\d{2}T/.test(s) && !Number.isNaN(Date.parse(s))), "review_at harus YYYY-MM-DD atau waktu ISO");

const schema = z.object({
  ad_id: z.string().regex(/^AD-\d{3}$/, "ad_id harus berformat AD-001"),
  choice: z.enum(["approve", "reject", "defer"]),
  reason: z.string().trim().min(3, "alasan minimal 3 karakter").max(300, "alasan maksimal 300 karakter"),
  review_at: reviewAt.optional(),
  suggestion_key: z.string().min(8).max(160).optional(),
  pic_id: z.string().min(1).max(64).optional(),
  applied: z.boolean().optional(),
});

const KEY_RE = /^[A-Za-z0-9._:-]{8,128}$/;

/**
 * Catatan keputusan internal atas saran mesin. Tidak mengubah iklan di Meta (tidak ada panggilan ke platform).
 * Sama kunci + payload → hasil sama; payload beda → 409. Saran yang sudah berubah → 409 SUGGESTION_STALE.
 * "Disetujui" berbeda dari "sudah dilaksanakan" (applied): hanya yang kedua memulai jeda 72 jam untuk kenaikan berikutnya.
 */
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
  if (v.applied && v.choice !== "approve") return unprocessable("Hanya keputusan disetujui yang bisa ditandai sudah dilaksanakan.", "APPLIED_REQUIRES_APPROVE");

  const hash = hashPayload({ ad_id: v.ad_id, choice: v.choice, reason: v.reason, review_at: v.review_at ?? null, suggestion_key: v.suggestion_key ?? null, pic_id: v.pic_id ?? null, applied: v.applied ?? false });
  const store = getDecisionStore(ctx);
  const decidedAt = toWibIso(getClock().now());

  // Ulangan dengan kunci yang sama dijawab dari catatan tersimpan, tanpa evaluasi ulang (saran bisa sudah berubah).
  // Pemeriksaan penahan dan kebasian saran hanya berlaku untuk catatan baru.
  const peek = await store.findIdem(ctx, { key, hash });
  if (peek?.kind === "conflict") return errorJson(409, "IDEMPOTENCY_CONFLICT", "Idempotency-Key sudah dipakai dengan isi yang berbeda.");
  if (peek?.kind === "replay") {
    const res: DecisionResponse = { ...buildEnvelope(ctx, ds, st, DEFAULT_FILTERS), decision: peek.record };
    return json(res, { status: 201, headers: { "Idempotent-Replay": "true" } });
  }

  if (metaHold(ds, st).held) return errorJson(409, "RECOMMENDATIONS_HELD", "Data Meta tertunda. Keputusan iklan ditahan sampai sinkronisasi selesai.");

  const run = await computeSuggestions(ctx, ds, st);
  const current = run.items[index]!.suggestion;
  let suggestion: { key: string; action: string; ruleVersion: string; snapshot: unknown } | null = null;
  if (v.suggestion_key) {
    if (v.suggestion_key !== current.key) return errorJson(409, "SUGGESTION_STALE", "Saran sudah berubah sejak layar dimuat. Muat ulang untuk melihat saran terbaru.");
    suggestion = {
      key: current.key,
      action: current.action,
      ruleVersion: current.rule_version,
      snapshot: { priority: current.priority, review_at: current.review_at, comparator: current.comparator, current: current.current, previous: current.previous, alerts: current.alerts.map((a) => a.code) },
    };
  }
  // Saran yang ditahan karena kualitas data tidak boleh disetujui; menolak atau menunda tetap boleh dicatat.
  if (current.action === "data_hold" && v.choice === "approve") {
    return errorJson(409, "SUGGESTION_HELD", "Saran ini ditahan karena kualitas data. Perbaiki data lebih dulu atau catat sebagai tunda.");
  }
  if (v.applied && !(current.action === "increase" || current.action === "reduce")) {
    return unprocessable("Tidak ada usulan perubahan budget pada saran ini yang bisa ditandai sudah dilaksanakan.", "NOTHING_TO_APPLY");
  }

  let pic = { id: ctx.user.id, name: ctx.user.name };
  if (v.pic_id && v.pic_id !== ctx.user.id) {
    const owners = await getProdukStore().owners({ code: ctx.storeId, uuid: ctx.storeUuid });
    const o = owners.find((x) => x.id === v.pic_id);
    if (!o) return unprocessable("PIC bukan pengguna dengan akses ke toko ini.", "UNKNOWN_PIC");
    pic = { id: o.id, name: o.name };
  }

  const out = await store.record(
    ctx,
    { adLabel: adApiId(index), choice: v.choice, reason: v.reason, reviewAt: v.review_at ?? current.review_at, pic, applied: v.applied ?? false, suggestion, decidedAt },
    { key, hash },
  );
  if (out.kind === "conflict") return errorJson(409, "IDEMPOTENCY_CONFLICT", "Idempotency-Key sudah dipakai dengan isi yang berbeda.");
  const res: DecisionResponse = { ...buildEnvelope(ctx, ds, st, DEFAULT_FILTERS), decision: out.record };
  return json(res, { status: 201, headers: out.kind === "replay" ? { "Idempotent-Replay": "true" } : undefined });
}
