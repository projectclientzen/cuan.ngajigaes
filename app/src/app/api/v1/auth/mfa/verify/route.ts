import { z } from "zod";
import { confirmMfaCode, errorJson, json, requireSession } from "@/server/auth";
import { checkMutation } from "@/server/auth-http";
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
  const a = await requireSession(undefined, { gantiSandi: true, alurMfa: true });
  if (!a.ok) return a.response;
  if (getEnv().mode === "demo" || !a.ctx.sessionId) return errorJson(404, "NOT_AVAILABLE", "MFA tidak dipakai pada mode demo.");
  const { ctx } = a;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return errorJson(422, "INVALID_BODY", "Masukkan kode verifikasi.");

  const now = new Date();
  const r = await withTx((tx) => confirmMfaCode(tx, ctx, parsed.data.code, now), getPool());
  if (!r.ok) {
    if (r.retryAfter !== null) return errorJson(429, "TOO_MANY_ATTEMPTS", "Terlalu banyak percobaan. Coba lagi nanti.", { "Retry-After": String(r.retryAfter) });
    return errorJson(401, "INVALID_CODE", "Kode salah atau sudah dipakai.");
  }
  return json({ ok: true, verified_at: now.toISOString() });
}
