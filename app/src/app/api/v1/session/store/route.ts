import { z } from "zod";
import { audit } from "@/server/audit";
import { errorJson, json, requireSession, requireStoreAccess } from "@/server/auth";
import { checkMutation } from "@/server/auth-http";
import { setSessionStore } from "@/server/auth-session";
import { getPool } from "@/server/db/pool";
import { withTx } from "@/server/db/tx";

const body = z.object({ store_id: z.string().trim().min(2).max(64) });

/**
 * Ganti toko aktif sesi. Satu-satunya jalan mengubah toko: grant dibaca dari access_grants, bukan dari klien.
 * Toko tanpa grant ditolak 403 (tanpa membedakan toko yang tidak ada) dan dicatat.
 */
export async function POST(req: Request) {
  const bad = checkMutation(req);
  if (bad) return bad;
  const a = await requireSession();
  if (!a.ok) return a.response;
  const { ctx } = a;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return errorJson(422, "INVALID_BODY", "store_id wajib diisi.");

  const target = await requireStoreAccess(ctx, parsed.data.store_id);
  if (!target.ok) return target.response;
  if (ctx.sessionId && ctx.storeUuid && target.store.code !== ctx.storeId) {
    await withTx(async (tx) => {
      await setSessionStore(tx, ctx.sessionId!, target.store.uuid);
      await audit(tx, {
        action: "store.switch",
        entity: "store",
        entityId: target.store.code,
        storeUuid: target.store.uuid,
        actorId: ctx.user.id,
        before: { store: ctx.storeId },
        after: { store: target.store.code },
      });
    }, getPool());
  }
  return json({ ok: true, store: { id: target.store.code, name: target.store.name } });
}
