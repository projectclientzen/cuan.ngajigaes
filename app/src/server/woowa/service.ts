// Penyambung: memilih penyimpanan menurut mode (demo = memori, test/live = PostgreSQL) dan membentuk aktor dari sesi.
import { ctxCan, type AuthContext } from "@/server/auth";
import { crmNow, db, requireContactScope, requireStoreUuid } from "@/server/crm/common";
import { getEnv } from "@/server/env";
import { selectTransport, woowaSendUnlocked } from "./index";
import type { Actor, Svc } from "./broadcasts";
import { demoDeps } from "./demo";
import { PgWoowaStore } from "./pg";

export function actorOf(ctx: AuthContext): Actor {
  return { id: ctx.user.id, can: (p) => ctxCan(ctx, p) };
}

/**
 * Pengendali dan penyimpanan untuk sesi ini. Demo memakai penyimpanan memori di atas CRM demo; test/live memakai PostgreSQL
 * dengan jam toko (virtual di test). Akun yang dibatasi produk saja tidak mendapat akses (butuh cakupan toko).
 */
export async function svcFor(ctx: AuthContext): Promise<Svc> {
  const env = getEnv();
  if (!ctx.storeUuid) return demoDeps();
  requireContactScope(ctx);
  const storeUuid = requireStoreUuid(ctx);
  const now = await crmNow(storeUuid);
  return { store: new PgWoowaStore(db(), storeUuid, () => now), transport: selectTransport(env), sendEnabled: woowaSendUnlocked(env) };
}
