// Tautan order hasil penawaran di PostgreSQL (U07). Keputusan murni ada di src/domain/pipeline/offer-link.ts.
// Dijalankan dalam putaran CRM SEBELUM penemuan pemicu akuisisi, supaya order tujuan yang cocok diklaim peluang lanjutan
// lebih dulu ("jangan membuat kartu akuisisi kedua untuk order yang sudah terhubung ke alur B", PRD 10).
// Hanya order LUNAS yang ditautkan; peluang menang lewat trigger bukti bayar (deals_win_needs_payment).

import { decideOfferLink, type CandidateOrder } from "@/domain/pipeline/offer-link";
import { appendOutbox } from "@/server/db/outbox";
import { maybeOne, rows, toSafeInt, type Queryable } from "@/server/db/tx";

const PAID_OK = ["paid", "settled", "partial_refund"];

interface OpenOffer {
  id: string;
  stage: string;
  contact_id: string;
  origin_order_id: string | null;
  link_state: string | null;
  link_reason: string | null;
  target_id: string;
  valid_hours: number | null;
  offered_at: Date;
  /** Masa berlaku tawaran Peta Produk (mengalahkan valid_hours penawaran). */
  map_expires_at: Date | null;
}

export interface OfferLinkStats {
  linked: number;
  ambiguous: number;
}

export async function linkOfferOrders(tx: Queryable, storeUuid: string, now: Date): Promise<OfferLinkStats> {
  const open = await rows<OpenOffer>(
    tx,
    `select d.id, d.stage, d.contact_id, d.origin_order_id, d.link_state, d.link_reason, f.target_id, f.valid_hours,
            (select min(h.changed_at) from stage_history h where h.deal_id = d.id and h.next_stage in ('ditawari', 'berminat')) as offered_at,
            (select q.expires_at from offer_queue q where q.offer_deal_id = d.id limit 1) as map_expires_at
       from deals d join offers f on f.id = d.offer_id
      where d.store_id = $1 and d.kind <> 'acquisition' and d.result_order_id is null and d.stage in ('ditawari', 'berminat')
      order by d.opened_at, d.id
        for update of d`,
    [storeUuid],
  );
  const stats: OfferLinkStats = { linked: 0, ambiguous: 0 };
  for (const d of open) {
    if (!d.offered_at) continue; // tanpa bukti "ditawari" tidak ada atribusi
    const cands = await rows<{ id: string; paid_at: Date; tv: string; taken: boolean }>(
      tx,
      `select o.id, o.paid_at, coalesce(sum(i.line_net) filter (where i.product_id = $3), 0)::int8::text as tv,
              exists (select 1 from deals x where x.result_order_id = o.id and x.id <> $4) as taken
         from orders o join order_items i on i.order_id = o.id and i.product_id = $3
        where o.store_id = $1 and o.contact_id = $2 and o.paid_at is not null and o.paid_at <= $5 and o.payment_status = any($6::text[])
        group by o.id, o.paid_at`,
      [storeUuid, d.contact_id, d.target_id, d.id, now, PAID_OK],
    );
    const candidates: CandidateOrder[] = cands.map((c) => ({ orderId: c.id, paidAt: c.paid_at, targetValue: toSafeInt(c.tv), takenByOtherDeal: c.taken }));
    const validHours = d.map_expires_at ? (d.map_expires_at.getTime() - d.offered_at.getTime()) / 3_600_000 : d.valid_hours;
    const decision = decideOfferLink({ offeredAt: d.offered_at, validHours, originOrderId: d.origin_order_id, candidates });
    if (decision.kind === "none") continue;

    if (decision.kind === "linked") {
      const upd = await maybeOne<{ id: string }>(
        tx,
        `update deals set result_order_id = $2, link_state = 'linked', link_reason = null, linked_at = $3, actual_value = $4,
                stage = 'menang', closed_at = $5
          where id = $1 and not exists (select 1 from deals x where x.result_order_id = $2) returning id`,
        [d.id, decision.orderId, now, decision.actualValue, decision.paidAt],
      );
      if (!upd) continue; // diklaim peluang lain di antara baca dan tulis: evaluasi ulang pada putaran berikutnya
      await tx.query(
        `insert into stage_history (store_id, deal_id, source, previous_stage, next_stage, changed_at, reason)
         values ($1, $2, 'event', $4, 'menang', $3, 'Order hasil penawaran terverifikasi')`,
        [storeUuid, d.id, now, d.stage],
      );
      stats.linked++;
      continue;
    }

    for (const orderId of decision.orderIds) {
      await tx.query(
        "insert into deal_link_candidates (store_id, deal_id, order_id, found_at) values ($1, $2, $3, $4) on conflict (deal_id, order_id) do nothing",
        [storeUuid, d.id, orderId, now],
      );
    }
    if (d.link_state !== "ambiguous" || d.link_reason !== decision.reason) {
      await tx.query("update deals set link_state = 'ambiguous', link_reason = $2 where id = $1", [d.id, decision.reason]);
      stats.ambiguous++;
    }
  }
  if (stats.linked + stats.ambiguous > 0) await appendOutbox(tx, storeUuid, "contact", null);
  return stats;
}
