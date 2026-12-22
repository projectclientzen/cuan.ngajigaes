// Potongan SQL HPP yang dipakai bersama oleh laporan mentah (pg.ts) dan agregat harian (aggregate.ts).

// HPP per baris item: snapshot bila ada, selain itu versi HPP yang berlaku pada waktu bayar. Versi dijadikan rentang
// [effective_at, versi berikutnya) lalu digabung dengan satu join, bukan subkueri per baris (41 ribu baris/ringkasan pada 100 ribu order).
export const COST_RANGES = `cv as (
  select product_id, unit_cost, effective_at, lead(effective_at) over (partition by product_id order by effective_at) as until_at
    from cost_versions
)`;
export const JOIN_COST = `left join cv v on v.product_id = i.product_id and v.effective_at <= o.paid_at and (v.until_at is null or o.paid_at < v.until_at)`;
export const ROW_COST = `coalesce(i.unit_cost_snapshot, v.unit_cost)`;
