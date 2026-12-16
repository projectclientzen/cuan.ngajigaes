// Satu putaran pengiriman untuk satu toko (PostgreSQL): pesan jatuh tempo lewat pengendali, lalu pemeriksaan pesan unknown.
import { getPool } from "@/server/db/pool";
import { getEnv } from "@/server/env";
import { dispatchDue, reconcileUnknown, type DispatchDeps } from "./controller";
import { selectTransport, woowaSendUnlocked } from "./index";
import { PgWoowaStore } from "./pg";

/** Masa tunggu sebelum pesan unknown diperiksa otomatis. */
export const RECONCILE_GRACE_MIN = 2;

export function depsFor(storeUuid: string, now: Date): DispatchDeps {
  const env = getEnv();
  return { store: new PgWoowaStore(getPool(), storeUuid, () => now), transport: selectTransport(env), sendEnabled: woowaSendUnlocked(env) };
}

export async function woowaTick(storeUuid: string, now: Date) {
  const deps = depsFor(storeUuid, now);
  const sent = await dispatchDue(deps, { limit: 200 });
  const checked = await reconcileUnknown(deps, { minAgeMinutes: RECONCILE_GRACE_MIN });
  return { ...sent, ...checked };
}
