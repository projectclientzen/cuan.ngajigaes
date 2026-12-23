// Reset MFA darurat (operator tunggal): dipakai hanya oleh scripts/ops-mfa-reset.ts dari shell server, bukan rute API.
import { audit } from "../../src/server/audit";
import { resetMfa } from "../../src/server/auth-mfa";
import { clearBucket } from "../../src/server/auth-ratelimit";
import { revokeAllSessions } from "../../src/server/auth-session";
import { maybeOne, type Queryable } from "../../src/server/db/tx";

/** Hapus pendaftaran MFA dan cabut semua sesi satu pengguna. Panggil di dalam transaksi. */
export async function emergencyMfaReset(tx: Queryable, login: string): Promise<{ userId: string; enrolled: boolean; sessions: number }> {
  const user = await maybeOne<{ id: string; enrolled: boolean }>(
    tx,
    "select u.id, exists (select 1 from user_mfa m where m.user_id = u.id and m.confirmed_at is not null) as enrolled from users u where u.login = $1",
    [login.trim().toLowerCase()],
  );
  if (!user) throw new Error("Pengguna tidak ditemukan.");
  await resetMfa(tx, user.id);
  const sessions = await revokeAllSessions(tx, user.id, "revoked_admin");
  await clearBucket(tx, `mfa:${user.id}`);
  await audit(tx, { action: "mfa.emergency_reset", entity: "user", entityId: user.id, actorId: null, reason: "Reset darurat dari shell server", after: { enrolled: user.enrolled, sessions_revoked: sessions } });
  return { userId: user.id, enrolled: user.enrolled, sessions };
}
