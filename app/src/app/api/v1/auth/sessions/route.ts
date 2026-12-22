import { z } from "zod";
import { audit } from "@/server/audit";
import { ctxCan, errorJson, json, requirePermission, requireSession } from "@/server/auth";
import { checkMutation } from "@/server/auth-http";
import { isUuid, loadAccess, revokeAllSessions } from "@/server/auth-session";
import { getPool } from "@/server/db/pool";
import { withTx } from "@/server/db/tx";
import { getEnv } from "@/server/env";

const body = z.object({
  /** Kosong = diri sendiri. Pengguna lain butuh izin access.manage (+ MFA segar). */
  user_id: z.string().optional(),
  /** Pertahankan sesi ini (hanya untuk diri sendiri). */
  keep_current: z.boolean().default(false),
});

/** Cabut semua sesi aktif pengguna. Diri sendiri: boleh kapan saja. Pengguna lain: access.manage + MFA segar. */
export async function POST(req: Request) {
  const bad = checkMutation(req);
  if (bad) return bad;
  if (getEnv().mode === "demo") return errorJson(404, "NOT_AVAILABLE", "Tidak ada sesi server pada mode demo.");
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return errorJson(422, "INVALID_BODY", "Isi tidak valid.");
  const { user_id, keep_current } = parsed.data;

  const own = !user_id;
  const a = own ? await requireSession() : await requirePermission("access.manage", req);
  if (!a.ok) return a.response;
  const { ctx } = a;
  if (!own && !isUuid(user_id)) return errorJson(422, "INVALID_BODY", "user_id tidak valid.");
  const target = own ? ctx.user.id : user_id!;
  if (!own && !ctxCan(ctx, "access.manage")) return errorJson(403, "FORBIDDEN", "Anda tidak memiliki akses ke data ini.");

  // Isolasi toko: access.manage berlaku per toko, jadi target harus punya akses ke toko sesi.
  if (!own && !(await loadAccess(getPool(), target)).some((x) => x.storeUuid === ctx.storeUuid)) return errorJson(403, "FORBIDDEN", "Anda tidak memiliki akses ke data ini.");

  const n = await withTx(async (tx) => {
    const count = await revokeAllSessions(tx, target, own ? "revoked_all" : "revoked_admin", { exceptId: own && keep_current ? (ctx.sessionId ?? undefined) : undefined });
    await audit(tx, {
      action: own ? "auth.revoke_all" : "auth.revoke_user",
      entity: "user",
      entityId: target,
      storeUuid: ctx.storeUuid,
      actorId: ctx.user.id,
      after: { revoked: count, keep_current: own && keep_current },
    });
    return count;
  }, getPool());
  return json({ ok: true, revoked: n });
}
