import { z } from "zod";
import { errorJson, json, requireSession } from "@/server/auth";
import { checkMutation } from "@/server/auth-http";
import { changePassword } from "@/server/auth-password";
import { SANDI_MIN } from "@/server/db/password";
import { getPool } from "@/server/db/pool";
import { getEnv } from "@/server/env";

const body = z.object({
  current_password: z.string().min(1).max(200),
  new_password: z.string().max(200),
  confirm_password: z.string().max(200),
  code: z.string().trim().max(32).optional(),
});

/** Ganti sandi sendiri. Boleh dipakai sesi yang dibatasi karena sandi sementara. */
export async function POST(req: Request) {
  const bad = checkMutation(req);
  if (bad) return bad;
  const a = await requireSession(req, { gantiSandi: true });
  if (!a.ok) return a.response;
  if (getEnv().mode === "demo" || !a.ctx.sessionId) return errorJson(404, "NOT_AVAILABLE", "Sandi tidak dipakai pada mode demo.");
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return errorJson(422, "INVALID_BODY", "Isi sandi lama dan sandi baru (paling panjang 200 karakter).");
  const { current_password: current, new_password: next, confirm_password: confirm, code } = parsed.data;
  if (next.length < SANDI_MIN) return errorJson(422, "WEAK_PASSWORD", `Sandi baru minimal ${SANDI_MIN} karakter.`);
  if (next !== confirm) return errorJson(422, "PASSWORD_MISMATCH", "Ulangan sandi baru tidak sama.");
  if (next === current) return errorJson(422, "PASSWORD_UNCHANGED", "Sandi baru harus berbeda dari sandi lama.");

  const r = await changePassword(getPool(), a.ctx, { current, next, code });
  switch (r.status) {
    case "blocked":
      return errorJson(429, "TOO_MANY_ATTEMPTS", "Terlalu banyak percobaan. Coba lagi nanti.", { "Retry-After": String(r.retryAfterSec) });
    case "wrong_password":
      return errorJson(422, "INVALID_CURRENT_PASSWORD", "Sandi lama salah.");
    case "mfa_required":
      return errorJson(422, "MFA_CODE_REQUIRED", "Masukkan kode verifikasi dua langkah.");
    case "wrong_code":
      return errorJson(401, "INVALID_CODE", "Kode salah atau sudah dipakai. Tunggu kode berikutnya.");
    case "ok":
      return json({ ok: true, mfa_enroll_required: r.mfaEnrollRequired });
  }
}
