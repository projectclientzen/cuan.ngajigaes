// WooWa tidak mengirim callback status, jadi bukti "sampai/dibaca" ditarik. Hanya dipanggil bila adaptor nyata terpilih (live).
import type { Pool } from "pg";
import { rows } from "@/server/db/tx";
import { syncBroadcast } from "./controller";
import type { NotifapiTransport } from "./notifapi";
import type { PgWoowaStore } from "./pg";

const HOUR = 3_600_000;
/** Jeda sebelum pesan yang sama ditanya lagi, dan umur maksimum pesan yang masih ditanya. */
const RECHECK_MS = 30 * 60_000;
const MAX_AGE_MS = 48 * HOUR;

/**
 * Tanyakan status pesan "diterima penyedia" yang belum punya bukti, dan pesan `unknown` yang msg_id-nya diketahui
 * (bukti sampai/dibaca menyelesaikannya), paling banyak `limit` per putaran. Tidak pernah mengirim.
 */
export async function reconcileSent(pool: Pool, store: PgWoowaStore, api: Pick<NotifapiTransport, "status">, now: Date, limit = 20): Promise<{ checked: number; updated: number }> {
  const due = await rows<{ provider_ref: string; broadcast_id: string | null }>(
    pool,
    `update messages set checked_at = $2 where id in (
       select id from messages where store_id = $1 and status in ('accepted', 'unknown') and provider_ref is not null and provider_ref not like 'rec-%'
          and claimed_at >= $3 and (checked_at is null or checked_at <= $4)
        order by checked_at nulls first, claimed_at limit $5 for update skip locked
     ) returning provider_ref, broadcast_id`,
    [store.storeId, now, new Date(now.getTime() - MAX_AGE_MS), new Date(now.getTime() - RECHECK_MS), limit],
  );
  let updated = 0;
  for (const { provider_ref, broadcast_id } of due) {
    const kind = await api.status(provider_ref);
    if (!kind) continue;
    await store.recordProviderEvent({ eventKey: `status:${provider_ref}:${kind}`, kind, providerRef: provider_ref, occurredAt: now }, now);
    await syncBroadcast(store, broadcast_id);
    updated++;
  }
  return { checked: due.length, updated };
}

/** Rekap harian: hanya baris yang msg_id-nya milik aplikasi yang dicatat (nomor yang sama dipakai juga untuk kiriman manual). */
export async function reconcileReport(pool: Pool, store: PgWoowaStore, api: Pick<NotifapiTransport, "report">, now: Date): Promise<{ items: number; matched: number }> {
  const items = await api.report("yesterday");
  const ours = new Set(
    (await rows<{ provider_ref: string }>(pool, "select provider_ref from messages where store_id = $1 and provider_ref = any($2::text[])", [store.storeId, items.map((i) => i.msgId)])).map((r) => r.provider_ref),
  );
  let matched = 0;
  for (const i of items) {
    if (!ours.has(i.msgId)) continue;
    await store.recordProviderEvent({ eventKey: `status:${i.msgId}:${i.kind}`, kind: i.kind, providerRef: i.msgId, occurredAt: now }, now);
    matched++;
  }
  return { items: items.length, matched };
}
