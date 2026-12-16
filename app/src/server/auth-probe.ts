import { auditBestEffort } from "./audit";
import type { AuthContext } from "./auth";
import { getPool } from "./db/pool";
import { getEnv } from "./env";

/**
 * Detail order yang tidak ditemukan di toko sesi tetapi ada di toko lain berarti ada yang menebak ID lintas toko
 * (U12/F13). Respons tetap 404 yang sama dengan order yang memang tidak ada; hanya audit_log yang membedakan.
 */
export async function auditCrossStoreOrderProbe(ctx: AuthContext, externalId: string, status: number): Promise<void> {
  if (status !== 404 || getEnv().mode === "demo" || !ctx.storeUuid) return;
  try {
    const r = await getPool().query("select 1 from orders where external_id = $1 and store_id <> $2 limit 1", [externalId, ctx.storeUuid]);
    if (r.rowCount) {
      await auditBestEffort({
        action: "access.denied",
        entity: "order",
        entityId: externalId.slice(0, 40),
        storeUuid: ctx.storeUuid,
        actorId: ctx.user.id,
        reason: "Order milik toko lain diminta",
      });
    }
  } catch (e) {
    console.error("[audit] pemeriksaan lintas toko gagal:", e instanceof Error ? e.message : "galat");
  }
}
