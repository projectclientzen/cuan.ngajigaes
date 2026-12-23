import { defaultPeriod } from "@/domain/metrics";
import { z } from "zod";
import { errorJson, json, requirePermission } from "@/server/auth";
import { parseBody, unprocessable } from "@/server/params";
import { buildEnvelope, loadContext } from "@/server/dataset";
import { loadSaranRule, ruleInfo, saveSaranRule } from "@/server/saran";
import { auditBestEffort } from "@/server/audit";

/** Parameter aturan saran yang berlaku (bawaan mode atau versi tersimpan toko). */
export async function GET(req: Request) {
  const a = await requirePermission("ads.read", req);
  if (!a.ok) return a.response;
  const { ds, st } = await loadContext(a.ctx);
  const rule = await loadSaranRule(a.ctx);
  return json({ ...buildEnvelope(a.ctx, ds, st, defaultPeriod()), rule: ruleInfo(rule), params: rule.params });
}

const schema = z.object({
  params: z.record(z.string(), z.unknown()),
  reason: z.string().trim().min(3).max(300),
  expected_version: z.number().int().min(0),
});

/** Versi parameter baru (append-only). Pemilik/pengaturan saja; tidak mengubah apa pun di platform iklan. */
export async function POST(req: Request) {
  const a = await requirePermission("settings.write", req);
  if (!a.ok) return a.response;
  const body = await parseBody(req, schema);
  if (!body.ok) return body.response;
  const r = await saveSaranRule(a.ctx, body.value.params, body.value.reason, body.value.expected_version);
  if (!r.ok) {
    if ("conflict" in r) return errorJson(409, "CONFLICT", "Versi aturan sudah berubah. Muat ulang sebelum menyimpan.");
    return unprocessable(r.invalid, "VALIDATION");
  }
  await auditBestEffort({ action: "ads.rule.save", entity: "ad_rule", entityId: String(r.rule.storedVersion), storeUuid: a.ctx.storeUuid, actorId: a.ctx.user.id, after: { version: r.rule.params.version }, reason: body.value.reason });
  return json({ rule: ruleInfo(r.rule), params: r.rule.params }, { status: 201 });
}
