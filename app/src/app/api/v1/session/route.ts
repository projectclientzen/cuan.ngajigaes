import { z } from "zod";
import { demoUserByRole, simStoreFor } from "@/demo/users";
import { ROLES } from "@/domain/permissions";
import { auditBestEffort } from "@/server/audit";
import { errorJson, json } from "@/server/auth";
import { checkMutation } from "@/server/auth-http";
import { clientIp } from "@/server/auth-keys";
import { loginWithPassword } from "@/server/auth-login";
import { revokeSession } from "@/server/auth-session";
import { getPool } from "@/server/db/pool";
import { getEnv } from "@/server/env";
import { getSession } from "@/server/session";
import { deviceCookie, readDeviceToken } from "@/server/trusted-device";

const demoBody = z.object({ role: z.enum(ROLES) });
const loginBody = z.object({
  login: z.string().trim().min(3).max(120),
  password: z.string().min(1).max(200),
  code: z.string().trim().max(32).optional(),
  remember: z.boolean().optional(),
});

/**
 * Masuk.
 * - demo: tombol "Masuk ke simulasi" ({ role }), tanpa DB.
 * - test/live: login + sandi (+ kode MFA bila akun mewajibkan) terhadap tabel users; sesi di auth_sessions,
 *   cookie hanya membawa id sesi baru (id lama dicabut). Pembatas laju bertahap; jawaban gagal selalu generik.
 */
export async function POST(req: Request) {
  const env = getEnv();
  const bad = checkMutation(req);
  if (bad) return bad;
  const raw = await req.json().catch(() => null);

  if (env.mode === "demo") {
    const parsed = demoBody.safeParse(raw);
    if (!parsed.success) return errorJson(422, "INVALID_BODY", "Peran tidak valid.");
    const user = demoUserByRole(parsed.data.role);
    const s = await getSession();
    s.userId = user.id;
    s.role = user.role;
    s.storeId = simStoreFor(env.mode).id;
    s.simulation = true;
    await s.save();
    return json({ ok: true, role: user.role });
  }

  const parsed = loginBody.safeParse(raw);
  if (!parsed.success) return errorJson(422, "INVALID_BODY", "Isi login dan sandi.");
  const s = await getSession();
  const r = await loginWithPassword(getPool(), {
    ...parsed.data,
    ip: clientIp(req),
    userAgent: req.headers.get("user-agent"),
    previousSessionId: s.sid ?? null,
    mfaKey: env.mfaKey,
    live: env.mode === "live",
    deviceToken: readDeviceToken(req),
  });
  switch (r.status) {
    case "invalid":
      return errorJson(401, "INVALID_CREDENTIALS", "Login atau sandi salah.");
    case "blocked":
      return errorJson(429, "TOO_MANY_ATTEMPTS", "Terlalu banyak percobaan. Coba lagi nanti.", { "Retry-After": String(r.retryAfterSec) });
    case "mfa_required":
      return errorJson(401, "MFA_CODE_REQUIRED", "Masukkan kode verifikasi dua langkah.");
    case "temp_dead":
      return r.used
        ? errorJson(403, "TEMP_PASSWORD_USED", "Sandi sementara ini sudah pernah dipakai. Minta sandi baru. Bila bukan Anda yang memakainya, sampaikan segera.")
        : errorJson(403, "TEMP_PASSWORD_EXPIRED", "Sandi sementara sudah kedaluwarsa. Minta sandi baru.");
    case "no_access":
      return errorJson(403, "NO_STORE_ACCESS", "Akun belum memiliki akses ke toko mana pun. Hubungi pemilik.");
    case "ok": {
      s.userId = undefined;
      s.role = undefined;
      s.storeId = undefined;
      s.simulation = undefined;
      s.sid = r.sessionId;
      await s.save();
      return json(
        { ok: true, role: r.role, store_id: r.storeCode, mfa_enroll_required: r.mfaEnrollRequired, password_change_required: r.passwordChangeRequired },
        { headers: r.deviceToken ? { "Set-Cookie": deviceCookie(r.deviceToken) } : undefined },
      );
    }
  }
}

/** Keluar: sesi dicabut di DB (test/live), cookie dihapus. */
export async function DELETE() {
  const s = await getSession();
  if (getEnv().mode !== "demo" && s.sid) {
    const pool = getPool();
    const row = (await pool.query<{ user_id: string; store_id: string | null }>("select user_id, store_id from auth_sessions where id = $1", [s.sid]).catch(() => null))?.rows[0];
    const done = await revokeSession(pool, s.sid, "logout").catch(() => false);
    if (row && done) await auditBestEffort({ action: "auth.logout", entity: "session", entityId: s.sid, actorId: row.user_id, storeUuid: row.store_id }, pool);
  }
  s.destroy();
  return json({ ok: true });
}
