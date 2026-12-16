import { z } from "zod";
import { audit, auditBestEffort } from "@/server/audit";
import { errorJson, json, requireSession } from "@/server/auth";
import { checkMutation } from "@/server/auth-http";
import { verifyMfa } from "@/server/auth-mfa";
import { MFA_POLICY, clearBucket, recordFailure, retryAfterSec } from "@/server/auth-ratelimit";
import { markMfaVerified } from "@/server/auth-session";
import { getPool } from "@/server/db/pool";
import { withTx } from "@/server/db/tx";
import { getEnv } from "@/server/env";

const body = z.object({ code: z.string().trim().min(6).max(32) });

/**
 * Step-up: bukti MFA (kode TOTP 6 digit atau kode cadangan sekali pakai) menyegarkan mfa_verified_at sesi ini.
 * Kode TOTP yang sama tidak bisa dipakai dua kali; kegagalan dibatasi lajunya per pengguna.
 */
export async function POST(req: Request) {
  const bad = checkMutation(req);
  if (bad) return bad;
  const a = await requireSession();
  if (!a.ok) return a.response;
  const env = getEnv();
  if (env.mode === "demo" || !a.ctx.sessionId) return errorJson(404, "NOT_AVAILABLE", "MFA tidak dipakai pada mode demo.");
  const { ctx } = a;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return errorJson(422, "INVALID_BODY", "Masukkan kode verifikasi.");

  const pool = getPool();
  const bucket = `mfa:${ctx.user.id}`;
  const now = new Date();
  const wait = await retryAfterSec(pool, [bucket], now);
  if (wait > 0) return errorJson(429, "TOO_MANY_ATTEMPTS", "Terlalu banyak percobaan. Coba lagi nanti.", { "Retry-After": String(wait) });

  const code = parsed.data.code;
  const proof = /^\d{6}$/.test(code) ? ({ kind: "totp", code } as const) : ({ kind: "recovery", code } as const);
  const ok = await withTx(async (tx) => {
    const v = await verifyMfa(tx, env.mfaKey, ctx.user.id, proof, now.getTime());
    if (v) {
      await markMfaVerified(tx, ctx.sessionId!, now);
      await audit(tx, { action: "mfa.verify", entity: "session", entityId: ctx.sessionId, storeUuid: ctx.storeUuid, actorId: ctx.user.id, after: { method: proof.kind } });
    }
    return v;
  }, pool);
  if (!ok) {
    await recordFailure(pool, bucket, MFA_POLICY, now);
    await auditBestEffort({ action: "mfa.verify_failed", entity: "session", entityId: ctx.sessionId, storeUuid: ctx.storeUuid, actorId: ctx.user.id, reason: "Kode tidak valid" }, pool);
    return errorJson(401, "INVALID_CODE", "Kode salah atau sudah dipakai.");
  }
  await clearBucket(pool, bucket);
  return json({ ok: true, verified_at: now.toISOString() });
}
