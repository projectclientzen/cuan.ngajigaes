import { json, requireSession } from "@/server/auth";
import { mfaStatus } from "@/server/auth-mfa";
import { getEnv } from "@/server/env";
import { getPool } from "@/server/db/pool";

/** Status MFA pengguna sesi. Demo tidak memakai MFA. */
export async function GET() {
  const a = await requireSession(undefined, { gantiSandi: true, alurMfa: true });
  if (!a.ok) return a.response;
  if (getEnv().mode === "demo") return json({ available: false, reason: "DEMO_MODE", enrolled: false, pending: false, recovery_left: 0, verified_at: null });
  const st = await mfaStatus(getPool(), a.ctx.user.id);
  return json({ available: true, enrolled: st.enrolled, pending: st.pending, recovery_left: st.recoveryLeft, verified_at: a.ctx.mfaVerifiedAt?.toISOString() ?? null });
}
