import { z } from "zod";
import { audit, auditBestEffort } from "@/server/audit";
import { errorJson, json, requireSession } from "@/server/auth";
import { checkMutation } from "@/server/auth-http";
import { confirmEnrollment } from "@/server/auth-mfa";
import { MFA_POLICY, clearBucket, recordFailure, retryAfterSec } from "@/server/auth-ratelimit";
import { markMfaVerified } from "@/server/auth-session";
import { getPool } from "@/server/db/pool";
import { withTx } from "@/server/db/tx";
import { getEnv } from "@/server/env";

const body = z.object({ code: z.string().trim().regex(/^\d{6}$/, "Kode harus 6 digit.") });

/** Konfirmasi pendaftaran dengan kode pertama. Mengembalikan kode cadangan sekali saja (hanya hash disimpan). */
export async function POST(req: Request) {
  const bad = checkMutation(req);
  if (bad) return bad;
  const a = await requireSession(undefined, { gantiSandi: true, alurMfa: true });
  if (!a.ok) return a.response;
  const env = getEnv();
  if (env.mode === "demo" || !a.ctx.sessionId) return errorJson(404, "NOT_AVAILABLE", "MFA tidak dipakai pada mode demo.");
  const { ctx } = a;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return errorJson(422, "INVALID_BODY", "Kode harus 6 digit.");

  const pool = getPool();
  const bucket = `mfa:${ctx.user.id}`;
  const wait = await retryAfterSec(pool, [bucket], new Date());
  if (wait > 0) return errorJson(429, "TOO_MANY_ATTEMPTS", "Terlalu banyak percobaan. Coba lagi nanti.", { "Retry-After": String(wait) });

  const now = new Date();
  const res = await withTx(async (tx) => {
    const r = await confirmEnrollment(tx, env.mfaKey, ctx.user.id, parsed.data.code, now.getTime());
    if (r) {
      await markMfaVerified(tx, ctx.sessionId!, now);
      await audit(tx, { action: "mfa.enroll_confirm", entity: "user", entityId: ctx.user.id, storeUuid: ctx.storeUuid, actorId: ctx.user.id });
    }
    return r;
  }, pool);
  if (!res) {
    await recordFailure(pool, bucket, MFA_POLICY, now);
    await auditBestEffort({ action: "mfa.enroll_failed", entity: "user", entityId: ctx.user.id, storeUuid: ctx.storeUuid, actorId: ctx.user.id, reason: "Kode tidak valid" }, pool);
    return errorJson(422, "INVALID_CODE", "Kode tidak cocok. Periksa jam perangkat lalu coba kode berikutnya.");
  }
  await clearBucket(pool, bucket);
  return json({ ok: true, recovery_codes: res.recoveryCodes, verified_at: now.toISOString() });
}
