// Nomor HP pembeli dari order Scalev sebagai identitas `phone` kontak toko itu (keputusan MZ 25 Des 2026). Dipakai
// apply (webhook, tarik ulang) dan backfill. Nomor hanya keluar dari sini dalam bentuk HMAC dan terenkripsi.
//  - Satu identitas per nomor per kontak (indeks unik 1250). Nomor berubah = identitas baru, yang lama tetap.
//  - verified_at dibiarkan kosong: cukup untuk mencocokkan balasan dan STOP, tidak untuk kirim (ERD 9).
import type { Queryable } from "../db/tx";
import { encryptValue, phoneDestKey } from "../woowa/identity";

export interface OrderPhone {
  storeUuid: string;
  contactId: string;
  /** ID pelanggan pada payload: harus sama dengan kontak order (kontak yang sudah dihapus tidak punya ID lagi). */
  customerId: string;
  e164: string;
  /** Order baru: nomor yang pernah dikosongkan retensi boleh diisi lagi. Order lama tidak menghidupkannya. */
  restore: boolean;
}

/** true bila identitas ditulis (baru atau diisi ulang). */
export async function saveOrderPhone(tx: Queryable, p: OrderPhone): Promise<boolean> {
  const r = await tx.query(
    // for key share: menunggu penghapusan data yang sedang berjalan, lalu syarat kontak diperiksa ulang.
    `insert into identities (contact_id, kind, namespace, lookup_hash, value_enc)
     select c.id, 'phone', 'wa', $4, $5 from contacts c
      where c.id = $1 and c.store_id = $2 and c.external_id = $3 and c.erased_at is null
        for key share of c
     on conflict (contact_id, lookup_hash) where kind = 'phone'
       do update set value_enc = excluded.value_enc where $6 and identities.value_enc = 'erased:v1'`,
    [p.contactId, p.storeUuid, p.customerId, phoneDestKey(p.e164), encryptValue(p.e164), p.restore],
  );
  return (r.rowCount ?? 0) > 0;
}
