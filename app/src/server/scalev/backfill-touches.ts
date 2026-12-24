// Isi jejak atribusi untuk order yang sudah ada: dari payload webhook yang tersimpan, dan (opsional) baca ulang API
// Scalev. Hanya menulis touches dan credits; order, pembayaran dan omzet tidak disentuh. Idempoten.
// Dry-run = transaksi yang sama lalu dibatalkan, jadi angkanya persis yang akan terjadi.
import type { Pool } from "pg";
import { attributeOrderTx, BELUM_BACA_DETAIL, recordOrderTouch } from "../meta/attribution";
import { maybeOne, rows, withTx } from "../db/tx";
import { safeErrorMessage } from "./errors";
import { attributionKeys, mergeAttribution, parseAttribution, parseEnvelope } from "./payload";
import type { ScalevReadClient } from "./read-client";
import type { SnapshotAttribution } from "./types";

export interface KoneksiBaca {
  id: string;
  store_id: string;
  mode: "simulation" | "live";
  secret_ref: string | null;
  capabilities: Record<string, unknown>;
  enabled: boolean;
}

export interface OpsiBackfill {
  terapkan: boolean;
  /** Order dibuat sejak waktu ini. */
  sejak: Date;
  /** Diisi = baca ulang dari API Scalev untuk order yang belum punya jejak. */
  klienUntuk?: (c: KoneksiBaca) => ScalevReadClient;
}

export interface RingkasanBackfill {
  disimpan: boolean;
  payload_dibaca: number;
  detail_api_dibaca: number;
  /** Order yang sumbernya memuat UTM atau cookie klik. */
  order_beratribusi: number;
  jejak_baru: number;
  jejak_diperbarui: number;
  jejak_sama: number;
  /** Order dengan jejak Scalev per kelas akuisisi sesudah perubahan. */
  kelas: Record<string, number>;
  /** Jejak yang cocok lewat ID iklan persis. */
  cocok_id: number;
  /** Jejak yang cocok lewat nama iklan (tepat satu). */
  cocok_nama: number;
  /** ID atau nama yang menunjuk lebih dari satu iklan: tanpa kredit. */
  ambigu: number;
  /** Order pada rentang tanpa UTM sama sekali. */
  tanpa_utm: number;
  /** Sumber UTM (menurut utm_content): bidang utm_* atau query event_source_url. */
  utm_detail: number;
  utm_url: number;
  /** Nama kunci atribusi yang terlihat di sumber (tanpa nilai). */
  bidang: string[];
  galat: string[];
}

class Batal {}

export async function backfillTouches(pool: Pool, o: OpsiBackfill): Promise<RingkasanBackfill> {
  const r: RingkasanBackfill = {
    disimpan: o.terapkan, payload_dibaca: 0, detail_api_dibaca: 0, order_beratribusi: 0, jejak_baru: 0, jejak_diperbarui: 0, jejak_sama: 0, kelas: {}, cocok_id: 0, cocok_nama: 0, ambigu: 0, tanpa_utm: 0, utm_detail: 0, utm_url: 0, bidang: [], galat: [],
  };
  const bidang = new Set<string>();
  const hints = new Map<string, { storeId: string; attribution: SnapshotAttribution | null }>();
  const add = (orderId: string, storeId: string, a: SnapshotAttribution | null | undefined) =>
    hints.set(orderId, { storeId, attribution: mergeAttribution(a, hints.get(orderId)?.attribution) ?? null });

  const events = await rows<{ store_id: string; order_id: string; payload: unknown }>(
    pool,
    `select e.store_id::text, o.id::text as order_id, e.payload
       from event_inbox e join orders o on o.store_id = e.store_id and o.external_id = e.payload->'data'->>'order_id'
      where e.source = 'scalev' and e.signature_valid and e.state = 'applied' and o.ordered_at >= $1 and o.order_status <> 'draft'
      order by e.received_at`,
    [o.sejak],
  );
  for (const e of events) {
    try {
      const { data } = parseEnvelope(e.payload);
      r.payload_dibaca++;
      for (const k of attributionKeys(data)) bidang.add(`webhook:${k}`);
      const a = parseAttribution(data);
      if (a) add(e.order_id, e.store_id, a);
    } catch (err) {
      r.galat.push(safeErrorMessage(err));
    }
  }

  if (o.klienUntuk) {
    const conns = await rows<KoneksiBaca>(
      pool, "select id::text, store_id::text, mode, secret_ref, capabilities, enabled from connections where provider = 'scalev' and enabled and store_id is not null order by created_at, id");
    for (const c of conns) {
      try {
        const open = await rows<{ id: string; external_id: string }>(
          pool,
          `select id::text, external_id from orders o where store_id = $1 and ordered_at >= $2 and order_status <> 'draft'
              and ${BELUM_BACA_DETAIL} order by ordered_at desc`,
          [c.store_id, o.sejak],
        );
        if (open.length === 0) continue;
        const client = o.klienUntuk(c);
        // UTM bisa saja hanya ada di daftar order, bukan di detail: keduanya dibaca.
        const listed = new Map<string, SnapshotAttribution>();
        let cursor: string | null = null;
        for (let page = 0; page < 200; page++) {
          const res = await client.listOrders({ updatedSince: o.sejak, cursor, limit: 100 });
          for (const it of res.items) {
            for (const k of it.attributionKeys ?? []) bidang.add(`daftar:${k}`);
            if (it.attribution) listed.set(it.externalId, it.attribution);
          }
          cursor = res.nextCursor;
          if (!cursor) break;
        }
        for (const ord of open) {
          try {
            const snap = await client.getOrder(ord.external_id);
            if (snap) r.detail_api_dibaca++;
            for (const k of snap?.attributionKeys ?? []) bidang.add(`detail:${k}`);
            const a = mergeAttribution(snap?.attribution, listed.get(ord.external_id));
            if (a) add(ord.id, c.store_id, a);
          } catch (err) {
            r.galat.push(safeErrorMessage(err));
          }
        }
      } catch (err) {
        r.galat.push(safeErrorMessage(err));
      }
    }
  }
  r.order_beratribusi = hints.size;

  // Aturan diterapkan ulang ke semua order yang sudah punya jejak (versi aturan baru, iklan yang baru tersinkron).
  for (const t of await rows<{ order_id: string; store_id: string }>(
    pool, "select t.order_id::text, t.store_id::text from touches t join orders o on o.id = t.order_id where t.origin = 'scalev' and o.ordered_at >= $1", [o.sejak])) {
    if (!hints.has(t.order_id)) add(t.order_id, t.store_id, null);
  }

  let berUtm = 0;
  for (const [orderId, h] of hints) {
    try {
      await withTx(async (tx) => {
        const ord = await maybeOne<{ ordered_at: Date }>(tx, "select ordered_at from orders where id = $1 for update", [orderId]);
        const hasil = await recordOrderTouch(tx, { storeId: h.storeId, orderId, orderedAt: ord!.ordered_at, attribution: h.attribution });
        if (hasil === "kosong") return;
        await attributeOrderTx(tx, h.storeId, orderId);
        const k = await maybeOne<{ kind: string; match_status: string; match_by: string | null; ber_utm: boolean; dari_url: boolean }>(
          tx,
          `select c.kind, t.match_status, t.match_by, t.utm <> '{}'::jsonb as ber_utm,
                  case when t.utm ? 'utm_content' then 'utm_content' = any(t.utm_url) else cardinality(t.utm_url) > 0 end as dari_url from credits c join touches t on t.order_id = c.order_id and t.origin = 'scalev'
            where c.order_id = $1 and c.kind <> 'assist'`,
          [orderId],
        );
        if (hasil === "baru") r.jejak_baru++;
        else if (hasil === "diperbarui") r.jejak_diperbarui++;
        else r.jejak_sama++;
        if (k) r.kelas[k.kind] = (r.kelas[k.kind] ?? 0) + 1;
        if (k?.ber_utm) {
          berUtm++;
          r[k.dari_url ? "utm_url" : "utm_detail"]++;
        }
        if (k?.match_status === "ambiguous") r.ambigu++;
        else if (k?.match_status === "matched") r[k.match_by === "name" ? "cocok_nama" : "cocok_id"]++;
        if (!o.terapkan) throw new Batal();
      }, pool);
    } catch (err) {
      if (!(err instanceof Batal)) r.galat.push(safeErrorMessage(err));
    }
  }
  const total = await maybeOne<{ n: number }>(pool, "select count(*)::int as n from orders where ordered_at >= $1 and order_status <> 'draft'", [o.sejak]);
  r.tanpa_utm = total!.n - berUtm;
  r.bidang = [...bidang].sort();
  return r;
}
