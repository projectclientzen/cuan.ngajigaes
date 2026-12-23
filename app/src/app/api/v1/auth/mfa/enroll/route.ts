import { audit } from "@/server/audit";
import { errorJson, json, requireSession } from "@/server/auth";
import { checkMutation } from "@/server/auth-http";
import { AlreadyEnrolledError, startEnrollment } from "@/server/auth-mfa";
import { getPool } from "@/server/db/pool";
import { withTx } from "@/server/db/tx";
import { getEnv } from "@/server/env";

/**
 * Mulai pendaftaran TOTP: kembalikan rahasia (teks base32) dan URI otpauth sekali ini. Rahasia disimpan terenkripsi
 * (AES-256-GCM, kunci MFA_ENCRYPTION_KEY) dan baru berlaku setelah /confirm. Pendaftaran yang sudah terkonfirmasi tidak bisa ditimpa.
 */
export async function POST(req: Request) {
  const bad = checkMutation(req);
  if (bad) return bad;
  const a = await requireSession(undefined, { gantiSandi: true, alurMfa: true });
  if (!a.ok) return a.response;
  const env = getEnv();
  if (env.mode === "demo") return errorJson(404, "NOT_AVAILABLE", "MFA tidak dipakai pada mode demo.");
  const { ctx } = a;
  try {
    const out = await withTx(async (tx) => {
      const r = await startEnrollment(tx, env.mfaKey, { id: ctx.user.id, login: ctx.user.login });
      await audit(tx, { action: "mfa.enroll_start", entity: "user", entityId: ctx.user.id, storeUuid: ctx.storeUuid, actorId: ctx.user.id });
      return r;
    }, getPool());
    return json({ secret: out.secret, otpauth_uri: out.uri, issuer: "NgajiGaes", digits: 6, period: 30 });
  } catch (e) {
    if (e instanceof AlreadyEnrolledError) return errorJson(409, "MFA_ALREADY_ENROLLED", "MFA sudah terdaftar. Hubungi pemilik untuk mengatur ulang.");
    throw e;
  }
}
