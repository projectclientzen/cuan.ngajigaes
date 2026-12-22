// Satu putaran pengiriman untuk satu toko (PostgreSQL): pesan jatuh tempo lewat pengendali, lalu pemeriksaan pesan unknown.
import { enqueue } from "@/server/db/jobs";
import { getPool } from "@/server/db/pool";
import { getEnv } from "@/server/env";
import { wibDayStart } from "@/domain/woowa/dispatch";
import { autoStop, dispatchDue, reconcileUnknown, type DispatchDeps } from "./controller";
import { selectTransport, woowaSendUnlocked } from "./index";
import { NotifapiTransport } from "./notifapi";
import { PgWoowaStore } from "./pg";
import { reconcileSent } from "./reconcile";

/** Masa tunggu sebelum pesan unknown diperiksa otomatis. */
export const RECONCILE_GRACE_MIN = 2;

export const DISCONNECTED_REASON = "Otomatis: perangkat WooWa terputus. Sambungkan lagi (scan QR di dashboard WooWa).";

export function depsFor(storeUuid: string, now: Date): DispatchDeps & { store: PgWoowaStore } {
  const env = getEnv();
  return { store: new PgWoowaStore(getPool(), storeUuid, () => now), transport: selectTransport(env), sendEnabled: woowaSendUnlocked(env) };
}

export async function woowaTick(storeUuid: string, now: Date) {
  const deps = depsFor(storeUuid, now);
  if (deps.transport instanceof NotifapiTransport && (await deps.store.dueMessages(now, 1)).length > 0 && (await deps.transport.disconnected()))
    await autoStop(deps.store, DISCONNECTED_REASON, now);
  // Adaptor nyata memberi jeda 3-8 detik per kiriman: putaran pendek agar pekerjaan lain di worker utama tidak tertahan.
  const sent = await dispatchDue(deps, { limit: deps.transport.real ? 5 : 200 });
  // Adaptor nyata tidak bisa mencari pesan unknown; memeriksanya hanya membuat worker tidak pernah tidur.
  const checked = deps.transport.real ? { checked: 0, resolved: 0 } : await reconcileUnknown(deps, { minAgeMinutes: RECONCILE_GRACE_MIN });
  if (deps.transport instanceof NotifapiTransport) {
    await reconcileSent(getPool(), deps.store, deps.transport, now);
    // Rekap harian dan cek sesi: satu pekerjaan per toko per hari WIB (handler di workers/woowa.ts).
    await enqueue(getPool(), { queue: "outbox", kind: "woowa.report", storeId: storeUuid, dedupeKey: `woowa.report:${storeUuid}:${wibDayStart(now).toISOString()}` });
  }
  return { ...sent, ...checked };
}
