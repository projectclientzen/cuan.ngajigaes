// Ganti sandi oleh pengguna yang sedang masuk: ganti biasa maupun mengganti sandi sementara.
import type { Pool } from "pg";
import { audit } from "./audit";
import { confirmMfaCode, type AuthContext } from "./auth";
import { mfaStatus } from "./auth-mfa";
import { ACCOUNT_POLICY, clearBucket, recordFailure, retryAfterSec } from "./auth-ratelimit";
import { revokeAllSessions } from "./auth-session";
import { hashPassword, verifyPassword } from "./db/password";
import { withTx } from "./db/tx";

export type GantiSandi =
  | { status: "ok"; mfaEnrollRequired: boolean }
  | { status: "blocked"; retryAfterSec: number }
  | { status: "wrong_password" }
  | { status: "mfa_required" }
  | { status: "wrong_code" };

/** Sandi baru sudah divalidasi pemanggil. Kegagalan sandi lama dibatasi seperti login, serentak pun antre. */
export function changePassword(pool: Pool, ctx: AuthContext, input: { current: string; next: string; code?: string }, now: Date = new Date()): Promise<GantiSandi> {
  const userId = ctx.user.id;
  const bucket = `pwchange:${userId}`;
  const event = { entity: "user", entityId: userId, storeUuid: ctx.storeUuid, actorId: userId };
  return withTx(async (tx): Promise<GantiSandi> => {
    await tx.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [bucket]);
    const wait = await retryAfterSec(tx, [bucket], now);
    if (wait > 0) return { status: "blocked", retryAfterSec: wait };
    const u = (await tx.query<{ password_hash: string | null; mfa_required: boolean; roles: string[] }>("select password_hash, mfa_required, roles from users where id = $1 for update", [userId])).rows[0];
    if (!u || !(await verifyPassword(input.current, u.password_hash))) {
      await recordFailure(tx, bucket, ACCOUNT_POLICY, now);
      await audit(tx, { ...event, action: "auth.password_change_failed", reason: "Sandi lama salah" });
      return { status: "wrong_password" };
    }
    const enrolled = (await mfaStatus(tx, userId)).enrolled;
    if (enrolled) {
      if (!input.code?.trim()) return { status: "mfa_required" };
      const m = await confirmMfaCode(tx, ctx, input.code, now);
      if (!m.ok) return m.retryAfter !== null ? { status: "blocked", retryAfterSec: m.retryAfter } : { status: "wrong_code" };
    }
    await tx.query(
      "update users set password_hash = $2, password_must_change = false, temp_password_expires_at = null, temp_password_used_at = null where id = $1",
      [userId, await hashPassword(input.next)],
    );
    const revoked = await revokeAllSessions(tx, userId, "password_changed", { exceptId: ctx.sessionId!, now });
    await audit(tx, { ...event, action: "auth.password_changed", after: { sessions_revoked: revoked } });
    await clearBucket(tx, bucket);
    return { status: "ok", mfaEnrollRequired: (u.mfa_required || u.roles.includes("owner")) && !enrolled };
  }, pool);
}
