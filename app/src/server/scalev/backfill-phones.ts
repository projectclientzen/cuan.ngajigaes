// Isi identitas telepon untuk order yang sudah ada: dari payload webhook tersimpan, dan (opsional) detail order API
// Scalev. Hanya menulis identities. Dry-run = satu transaksi yang sama lalu dibatalkan. Ringkasan hanya angka.
import type { Pool } from "pg";
import { maybeOne, rows, withTx } from "../db/tx";
import type { KoneksiBaca } from "./backfill-touches";
import { safeErrorMessage } from "./errors";
import { parseCustomer, parseEnvelope, phoneKeys } from "./payload";
import { saveOrderPhone } from "./phone";
import type { ScalevReadClient } from "./read-client";
import type { OrderSnapshot } from "./types";

export interface OpsiBackfillNomor {
  terapkan: boolean;
  /** Order dibuat sejak waktu ini. */
  sejak: Date;
  /** Diisi = baca detail order dari API Scalev untuk kontak yang belum punya nomor. */
  klienUntuk?: (c: KoneksiBaca) => ScalevReadClient;
}

export interface RingkasanNomor {
  disimpan: boolean;
  order_dibaca: number;
  detail_api_dibaca: number;
  nomor_valid: number;
  nomor_tidak_valid: number;
  /** Order yang dibaca tetapi sumbernya tanpa bidang nomor. */
  tanpa_bidang: number;
  /** Kontak dengan order pada rentang yang (sesudah proses ini) tetap tanpa nomor. */
  kontak_tanpa_nomor: number;
  identitas_baru: number;
  /** Nama kunci nomor yang terlihat di sumber (tanpa nilai). */
  bidang: string[];
  galat: string[];
}

interface Target {
  store_id: string;
  order_id: string;
  external_id: string;
  contact_id: string;
}
type Hasil = Target & { customer: OrderSnapshot["customer"] };

const PUNYA_NOMOR = "exists (select 1 from identities i where i.contact_id = o.contact_id and i.kind = 'phone' and i.value_enc <> 'erased:v1')";

class Batal {}

export async function backfillPhones(pool: Pool, o: OpsiBackfillNomor): Promise<RingkasanNomor> {
  const r: RingkasanNomor = { disimpan: o.terapkan, order_dibaca: 0, detail_api_dibaca: 0, nomor_valid: 0, nomor_tidak_valid: 0, tanpa_bidang: 0, kontak_tanpa_nomor: 0, identitas_baru: 0, bidang: [], galat: [] };
  const bidang = new Set<string>();
  const hasil = new Map<string, Hasil>();
  // Nomor valid menang atas tidak valid, tidak valid menang atas tanpa bidang.
  const skor = (c: OrderSnapshot["customer"]) => (c?.phone ? 2 : c?.phone === null ? 1 : 0);
  const add = (t: Target, customer: OrderSnapshot["customer"]) => {
    const cur = hasil.get(t.order_id);
    if (!cur || skor(customer) > skor(cur.customer)) hasil.set(t.order_id, { ...t, customer });
  };

  const events = await rows<Target & { payload: unknown }>(
    pool,
    `select e.store_id::text, o.id::text as order_id, o.external_id, o.contact_id::text, e.payload
       from event_inbox e join orders o on o.store_id = e.store_id and o.external_id = e.payload->'data'->>'order_id'
      where e.source = 'scalev' and e.signature_valid and e.state = 'applied' and o.ordered_at >= $1 and o.contact_id is not null
      order by e.received_at desc`,
    [o.sejak],
  );
  for (const { payload, ...t } of events) {
    try {
      const { data } = parseEnvelope(payload);
      for (const k of phoneKeys(data)) bidang.add(`webhook:${k}`);
      add(t, parseCustomer(data));
    } catch (err) {
      r.galat.push(safeErrorMessage(err));
    }
  }

  if (o.klienUntuk) {
    const conns = await rows<KoneksiBaca>(
      pool, "select id::text, store_id::text, mode, secret_ref, capabilities, enabled from connections where provider = 'scalev' and enabled and store_id is not null order by created_at, id");
    for (const c of conns) {
      try {
        const open = await rows<Target>(
          pool,
          `select o.store_id::text, o.id::text as order_id, o.external_id, o.contact_id::text
             from orders o join contacts k on k.id = o.contact_id
            where o.store_id = $1 and o.ordered_at >= $2 and k.erased_at is null and not ${PUNYA_NOMOR}
            order by o.ordered_at desc`,
          [c.store_id, o.sejak],
        );
        if (open.length === 0) continue;
        const client = o.klienUntuk(c);
        // Hemat kuota: berhenti membaca order sebuah kontak begitu nomornya didapat.
        const selesai = new Set([...hasil.values()].filter((h) => h.customer?.phone).map((h) => h.contact_id));
        for (const t of open) {
          if (selesai.has(t.contact_id)) continue;
          try {
            const snap = await client.getOrder(t.external_id);
            if (!snap) continue;
            r.detail_api_dibaca++;
            for (const k of snap.phoneKeys ?? []) bidang.add(`detail:${k}`);
            add(t, snap.customer);
            if (snap.customer?.phone) selesai.add(t.contact_id);
          } catch (err) {
            r.galat.push(safeErrorMessage(err));
          }
        }
      } catch (err) {
        r.galat.push(safeErrorMessage(err));
      }
    }
  }

  r.order_dibaca = hasil.size;
  for (const h of hasil.values()) r[h.customer?.phone ? "nomor_valid" : h.customer?.phone === null ? "nomor_tidak_valid" : "tanpa_bidang"]++;

  try {
    await withTx(async (tx) => {
      for (const h of hasil.values()) {
        if (!h.customer?.phone) continue;
        if (await saveOrderPhone(tx, { storeUuid: h.store_id, contactId: h.contact_id, customerId: h.customer.externalId, e164: h.customer.phone, restore: false })) r.identitas_baru++;
      }
      const sisa = await maybeOne<{ n: number }>(
        tx,
        `select count(distinct o.contact_id)::int as n from orders o join contacts k on k.id = o.contact_id where o.ordered_at >= $1 and k.erased_at is null and not ${PUNYA_NOMOR}`,
        [o.sejak],
      );
      r.kontak_tanpa_nomor = sisa!.n;
      if (!o.terapkan) throw new Batal();
    }, pool);
  } catch (err) {
    if (!(err instanceof Batal)) throw err;
  }
  r.bidang = [...bidang].sort();
  return r;
}
