# Agen Q · Performa ringkasan 100.000 order

Branch `agen/performa-ringkasan` dari `56726e0`. Lokal, data simulasi, tanpa deploy atau API luar.

**Target tercapai di mesin lokal untuk data yang diam** (p95 ≤ 1.500 ms). Ini bukan angka VPS: mesin ini 4 vCPU, `fsync=off`, tanpa proksi TLS, dan tidak berbagi beban. `deploy/latihan/bukti-beban.sh` (Docker) tidak dijalankan. Uji ulang di VPS jam sepi tetap wajib.

## Sebelum dan sesudah (`app/scripts/perf-run.ts`, 100.040 order, 30 iterasi)

| Skenario | p50 ms | p95 ms | maks ms | permintaan/dtk | galat |
|---|---|---|---|---|---|
| GET /overview, 1 pengguna | 536 → 45 | **617 → 50** | 621 → 52 | 1,8 → 21,8 | 0/0 |
| GET /overview, 10 pengguna | 2.199 → 162 | **2.647 → 199** | 3.072 → 222 | 4,5 → 60,4 | 0/0 |
| Campuran, 10 pengguna | 1.833 → 178 | **2.346 → 244** | 2.728 → 321 | 5,9 → 56,2 | 0/0 |

p95 per endpoint pada skenario campuran:

| Endpoint | sebelum | sesudah |
|---|---|---|
| /overview | 2465 | 209 |
| /ads/insights | 2275 | 249 |
| /orders | 1085 | 145 |
| /finance | 2572 | 263 |
| /ads/suggestions | 2036 | 187 |

Berkas mentah: `eksekusi/bukti-perf/ringkasan-100k-agenQ-before.json` dan `-after.json`.

### Sambil ada tulisan (10 pengguna × 30 `/overview`, satu order diubah berkala)

| Jeda tulisan | p95 sebelum | p95 sesudah | maks sesudah |
|---|---|---|---|
| 2 detik | 2.876 ms | 821 ms | 932 ms |
| 0,5 detik | 4.383 ms | **1.742 ms** (di atas 1.500) | 3.782 ms |

Jumlah tulisan per run tidak sama (run yang lebih cepat selesai dengan lebih sedikit tulisan). Sisa biaya: setiap perubahan order mengubah sidik jari cache, lalu 100.000 order dimuat ulang dari PostgreSQL (± 0,5 dtk). Perilaku ini sudah ada sebelum perubahan ini. Menghilangkannya berarti daftar order, iklan dan saran juga harus dibaca dari agregat, pekerjaan tersendiri.

Jalur dingin (proses baru, agregat kosong): permintaan `/overview` pertama 1,2 dtk, berikutnya 60–70 ms.

## Penyebab

1. Setiap `/overview` memindai order berkali-kali di PostgreSQL: ekonomi per produk (subkueri per order), HPP per produk, laporan harian, HPP kosong. ± 230 ms CPU database per permintaan.
2. Satu proses Node memindai 100.000 order berulang kali (ringkasan harian, statistik iklan per jendela) dan `/orders` mengurai nomor ID di setiap perbandingan sort lalu membuat 50.000 baris respons untuk menampilkan 25.

## Perbaikan

- **Migrasi `0970_agregat_harian.sql`**: `agg_days`, `agg_sales_daily`, `agg_missing_daily`, `agg_cost_gen`. Trigger tertunda menandai tanggal WIB kotor dalam transaksi yang sama dengan perubahan `orders`/`order_items`; versi HPP baru menandai semuanya. Refund, biaya dan belanja Meta tidak diagregasi (tetap dibaca dari tabel mentah, jadi koreksi langsung terlihat).
- **`server/finance/aggregate.ts`**: tanggal kotor dibangun ulang saat dibaca (satu pembangun per toko, `FOR UPDATE SKIP LOCKED`, tidak menunggu penulis). Bila tidak bisa dipastikan segar atau gagal, laporan memakai kueri mentah.
- **`domain/order-index.ts`**: indeks order lunas per hari dan urutan order disimpan hanya untuk array yang dibekukan (repository PostgreSQL dan pemotongan cakupan akses). Mode demo dihitung ulang seperti sebelumnya.
- `/orders` memetakan satu halaman saja; ekspor tetap memetakan semua.
- `perf-run.ts`: server dijalankan langsung (bukan `npx`), sebelumnya `next-server` yatim membuat skrip menggantung.

Toko dan peran: kunci agregat adalah `store_id`; pembatasan peran/produk tetap diterapkan di lapisan yang sama. Cache indeks menempel pada objek array, jadi cakupan terbatas punya indeksnya sendiri.

## Kesetaraan angka

- `tests/integration/agregat-setara.test.ts` (8 tes, seed uji): kueri mentah = agregat sesudah refund, order jadi lunas, SKU tak terpetakan, order tanpa item, draft/batal/hapus, HPP baru, rollback, tanggal terkunci penulis, baca-tulis bersamaan. Kontrol Rp52.007.000 tetap; Rp28.176.825 dijaga tes yang sudah ada.
- `scripts/perf-setara.ts` pada 100.040 order: 5 rentang × 2 toko, sebelum dan sesudah koreksi, semuanya setara.
- Respons API kode lama vs baru pada data 100.000 order yang sudah diberi refund, koreksi HPP, order tanpa item, draft/batal dan koreksi belanja Meta: 818 permintaan, 6 peran. Semua respons JSON identik; yang berbeda hanya 12 halaman HTML 404 (URL salah di skrip saya) karena memuat build ID.

## Catatan untuk penggabungan dan operasi

- Peran database aplikasi yang terpisah dari pemilik skema butuh `select, insert, update, delete` pada tiga tabel `agg_*` dan `select` pada `agg_cost_gen`. Staging sekarang memakai satu peran superuser.
- Agregat boleh dikosongkan kapan saja: `delete from agg_days;`. Wajib dilakukan bila data dimuat dengan trigger mati (`session_replication_role = replica`, `pg_restore --disable-triggers` data saja). Restore penuh biasa tidak perlu.
- Impor massal lebih lambat karena trigger per baris: `perf:seed` 100.000 order 11,6 → 20,4 dtk. Satu webhook menambah 1–2 upsert.
- Transaksi yang mengubah order di banyak tanggal sekaligus bisa bertabrakan (deadlock) dengan transaksi serupa. Webhook mengubah satu order per transaksi.
- Ukuran tabel agregat pada 100.000 order: 128 kB.

## Rencana eksekusi (ID disamarkan; tidak ada data pribadi)

### Sebelum

```
### Q1 productEconomy (order lunas per produk pertama)
                                                                             QUERY PLAN                                                                              
---------------------------------------------------------------------------------------------------------------------------------------------------------------------
 GroupAggregate (actual time=257.176..261.945 rows=6 loops=1)
   Group Key: ((SubPlan 1))
   Buffers: shared hit=173040
   ->  Sort (actual time=256.210..258.890 rows=42697 loops=1)
         Sort Key: ((SubPlan 1))
         Sort Method: quicksort  Memory: 3367kB
         Buffers: shared hit=173040
         ->  Bitmap Heap Scan on orders o (actual time=163.310..248.274 rows=42697 loops=1)
               Recheck Cond: ((store_id = '<id>'::uuid) AND (paid_on >= '2026-11-24'::date) AND (paid_on <= '2026-12-08'::date))
               Heap Blocks: exact=2203
               Buffers: shared hit=173037
               ->  Bitmap Index Scan on orders_paid_on (actual time=1.304..1.304 rows=42938 loops=1)
                     Index Cond: ((store_id = '<id>'::uuid) AND (paid_on >= '2026-11-24'::date) AND (paid_on <= '2026-12-08'::date))
                     Buffers: shared hit=46
               SubPlan 1
                 ->  Limit (actual time=0.002..0.002 rows=1 loops=42697)
                       Buffers: shared hit=170788
                       ->  Index Scan using order_items_order_id_external_line_key on order_items i0 (actual time=0.001..0.001 rows=1 loops=42697)
                             Index Cond: (order_id = o.id)
                             Buffers: shared hit=170788
 Planning:
   Buffers: shared hit=381
 Planning Time: 1.088 ms
 Execution Time: 277.807 ms
(24 rows)

### Q2 productCosts
                                                                                               QUERY PLAN                                                                                                
---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
 GroupAggregate (actual time=217.834..225.157 rows=6 loops=1)
   Group Key: per_order.product_id
   Buffers: shared hit=174582
   ->  Sort (actual time=216.546..220.037 rows=42697 loops=1)
         Sort Key: per_order.product_id
         Sort Method: quicksort  Memory: 3564kB
         Buffers: shared hit=174582
         ->  Subquery Scan on per_order (actual time=87.479..207.096 rows=42697 loops=1)
               Buffers: shared hit=174582
               ->  GroupAggregate (actual time=87.476..202.784 rows=42697 loops=1)
                     Group Key: o.id
                     Buffers: shared hit=174582
                     ->  Sort (actual time=87.378..97.957 rows=42697 loops=1)
                           Sort Key: o.id
                           Sort Method: quicksort  Memory: 4029kB
                           Buffers: shared hit=3794
                           ->  Hash Left Join (actual time=39.067..75.546 rows=42697 loops=1)
                                 Hash Cond: (i.product_id = v.product_id)
                                 Join Filter: ((v.effective_at <= o.paid_at) AND ((v.until_at IS NULL) OR (o.paid_at < v.until_at)))
                                 Buffers: shared hit=3794
                                 ->  Hash Right Join (actual time=38.958..68.839 rows=42697 loops=1)
                                       Hash Cond: (i.order_id = o.id)
                                       Buffers: shared hit=3790
                                       ->  Seq Scan on order_items i (actual time=0.009..6.969 rows=100040 loops=1)
                                             Buffers: shared hit=1541
                                       ->  Hash (actual time=38.656..38.658 rows=42697 loops=1)
                                             Buckets: 65536  Batches: 1  Memory Usage: 2847kB
                                             Buffers: shared hit=2249
                                             ->  Bitmap Heap Scan on orders o (actual time=22.728..31.252 rows=42697 loops=1)
                                                   Recheck Cond: ((store_id = '<id>'::uuid) AND (paid_on >= '2026-11-24'::date) AND (paid_on <= '2026-12-08'::date))
                                                   Heap Blocks: exact=2203
                                                   Buffers: shared hit=2249
                                                   ->  Bitmap Index Scan on orders_paid_on (actual time=1.220..1.221 rows=42938 loops=1)
                                                         Index Cond: ((store_id = '<id>'::uuid) AND (paid_on >= '2026-11-24'::date) AND (paid_on <= '2026-12-08'::date))
                                                         Buffers: shared hit=46
                                 ->  Hash (actual time=0.089..0.092 rows=9 loops=1)
                                       Buckets: 1024  Batches: 1  Memory Usage: 9kB
                                       Buffers: shared hit=4
                                       ->  Subquery Scan on v (actual time=0.079..0.086 rows=9 loops=1)
                                             Buffers: shared hit=4
                                             ->  WindowAgg (actual time=0.077..0.082 rows=9 loops=1)
                                                   Buffers: shared hit=4
                                                   ->  Sort (actual time=0.064..0.065 rows=9 loops=1)
                                                         Sort Key: cost_versions.product_id, cost_versions.effective_at
                                                         Sort Method: quicksort  Memory: 25kB
                                                         Buffers: shared hit=4
                                                         ->  Seq Scan on cost_versions (actual time=0.011..0.012 rows=9 loops=1)
                                                               Buffers: shared hit=1
                     SubPlan 1
                       ->  Limit (actual time=0.002..0.002 rows=1 loops=42697)
                             Buffers: shared hit=170788
                             ->  Index Scan using order_items_order_id_external_line_key on order_items i0 (actual time=0.001..0.001 rows=1 loops=42697)
                                   Index Cond: (order_id = o.id)
                                   Buffers: shared hit=170788
 Planning:
   Buffers: shared hit=141
 Planning Time: 0.724 ms
 Execution Time: 227.883 ms
(58 rows)

### Q3 daily: order lunas per hari
                                                                      QUERY PLAN                                                                       
-------------------------------------------------------------------------------------------------------------------------------------------------------
 HashAggregate (actual time=312.257..312.280 rows=30 loops=1)
   Group Key: o.paid_on
   Batches: 1  Memory Usage: 48kB
   Buffers: shared hit=3755, temp read=1542 written=1895
   CTE ord
     ->  Seq Scan on orders o_2 (actual time=0.021..20.853 rows=85110 loops=1)
           Filter: ((paid_on >= '2026-11-16'::date) AND (paid_on <= '2026-12-15'::date) AND (store_id = '<id>'::uuid))
           Rows Removed by Filter: 14930
           Buffers: shared hit=2213
   ->  Hash Join (actual time=254.115..298.739 rows=85110 loops=1)
         Hash Cond: (o.id = po.id)
         Buffers: shared hit=3755, temp read=1542 written=1895
         ->  CTE Scan on ord o (actual time=0.024..9.020 rows=85110 loops=1)
               Buffers: shared hit=1, temp read=520 written=1
         ->  Hash (actual time=254.077..254.088 rows=85110 loops=1)
               Buckets: 131072 (originally 1024)  Batches: 1 (originally 1)  Memory Usage: 6344kB
               Buffers: shared hit=3754, temp read=1022 written=1894
               ->  Subquery Scan on po (actual time=185.388..237.907 rows=85110 loops=1)
                     Buffers: shared hit=3754, temp read=1022 written=1894
                     ->  HashAggregate (actual time=185.386..228.752 rows=85110 loops=1)
                           Group Key: o_1.id
                           Batches: 5  Memory Usage: 8257kB  Disk Usage: 3584kB
                           Buffers: shared hit=3754, temp read=1022 written=1894
                           ->  Hash Left Join (actual time=35.340..150.181 rows=85110 loops=1)
                                 Hash Cond: (i.product_id = v.product_id)
                                 Join Filter: ((v.effective_at <= o_1.paid_at) AND ((v.until_at IS NULL) OR (o_1.paid_at < v.until_at)))
                                 Buffers: shared hit=3754, temp read=670 written=1189
                                 ->  Hash Left Join (actual time=35.285..130.978 rows=85110 loops=1)
                                       Hash Cond: (o_1.id = i.order_id)
                                       Buffers: shared hit=3753, temp read=670 written=1189
                                       ->  CTE Scan on ord o_1 (actual time=0.001..50.697 rows=85110 loops=1)
                                             Buffers: shared hit=2212, temp written=519
                                       ->  Hash (actual time=35.094..35.095 rows=100040 loops=1)
                                             Buckets: 131072  Batches: 2  Memory Usage: 5130kB
                                             Buffers: shared hit=1541, temp written=440
                                             ->  Seq Scan on order_items i (actual time=0.006..13.369 rows=100040 loops=1)
                                                   Buffers: shared hit=1541
                                 ->  Hash (actual time=0.041..0.045 rows=9 loops=1)
                                       Buckets: 1024  Batches: 1  Memory Usage: 9kB
                                       Buffers: shared hit=1
                                       ->  Subquery Scan on v (actual time=0.029..0.038 rows=9 loops=1)
                                             Buffers: shared hit=1
                                             ->  WindowAgg (actual time=0.028..0.035 rows=9 loops=1)
                                                   Buffers: shared hit=1
                                                   ->  Sort (actual time=0.021..0.023 rows=9 loops=1)
                                                         Sort Key: cost_versions.product_id, cost_versions.effective_at
                                                         Sort Method: quicksort  Memory: 25kB
                                                         Buffers: shared hit=1
                                                         ->  Seq Scan on cost_versions (actual time=0.008..0.009 rows=9 loops=1)
                                                               Buffers: shared hit=1
 Planning:
   Buffers: shared hit=8
 Planning Time: 0.634 ms
 Execution Time: 314.361 ms
(54 rows)

### Q4 missingCosts
                                                                                         QUERY PLAN                                                                                          
---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
 GroupAggregate (actual time=51.206..51.217 rows=0 loops=1)
   Group Key: p.sku, p.name
   Buffers: shared hit=3795
   ->  Sort (actual time=51.204..51.214 rows=0 loops=1)
         Sort Key: p.sku, p.name
         Sort Method: quicksort  Memory: 25kB
         Buffers: shared hit=3795
         ->  Hash Left Join (actual time=51.180..51.189 rows=0 loops=1)
               Hash Cond: (i.product_id = p.id)
               Buffers: shared hit=3792
               ->  Hash Left Join (actual time=51.178..51.187 rows=0 loops=1)
                     Hash Cond: (i.product_id = v.product_id)
                     Join Filter: ((v.effective_at <= o.paid_at) AND ((v.until_at IS NULL) OR (o.paid_at < v.until_at)))
                     Filter: (COALESCE(i.unit_cost_snapshot, v.unit_cost) IS NULL)
                     Rows Removed by Filter: 41773
                     Buffers: shared hit=3792
                     ->  Hash Join (actual time=18.087..46.130 rows=41773 loops=1)
                           Hash Cond: (i.order_id = o.id)
                           Buffers: shared hit=3791
                           ->  Seq Scan on order_items i (actual time=0.006..6.598 rows=100040 loops=1)
                                 Buffers: shared hit=1541
                           ->  Hash (actual time=18.002..18.005 rows=41773 loops=1)
                                 Buckets: 65536  Batches: 1  Memory Usage: 2797kB
                                 Buffers: shared hit=2250
                                 ->  Bitmap Heap Scan on orders o (actual time=1.567..11.575 rows=41773 loops=1)
                                       Recheck Cond: ((store_id = '<id>'::uuid) AND (paid_on >= '2026-12-01'::date) AND (paid_on <= '2026-12-15'::date))
                                       Heap Blocks: exact=2204
                                       Buffers: shared hit=2250
                                       ->  Bitmap Index Scan on orders_paid_on (actual time=1.292..1.293 rows=42049 loops=1)
                                             Index Cond: ((store_id = '<id>'::uuid) AND (paid_on >= '2026-12-01'::date) AND (paid_on <= '2026-12-15'::date))
                                             Buffers: shared hit=46
                     ->  Hash (actual time=0.039..0.042 rows=9 loops=1)
                           Buckets: 1024  Batches: 1  Memory Usage: 9kB
                           Buffers: shared hit=1
                           ->  Subquery Scan on v (actual time=0.030..0.039 rows=9 loops=1)
                                 Buffers: shared hit=1
                                 ->  WindowAgg (actual time=0.029..0.035 rows=9 loops=1)
                                       Buffers: shared hit=1
                                       ->  Sort (actual time=0.020..0.021 rows=9 loops=1)
                                             Sort Key: cost_versions.product_id, cost_versions.effective_at
                                             Sort Method: quicksort  Memory: 25kB
                                             Buffers: shared hit=1
                                             ->  Seq Scan on cost_versions (actual time=0.008..0.009 rows=9 loops=1)
                                                   Buffers: shared hit=1
               ->  Hash (never executed)
                     ->  Seq Scan on products p (never executed)
 Planning:
   Buffers: shared hit=73
 Planning Time: 0.676 ms
 Execution Time: 51.329 ms
(50 rows)

### Q5 sidik jari cache order
                                                      QUERY PLAN                                                       
-----------------------------------------------------------------------------------------------------------------------
 Result (actual time=46.278..46.283 rows=1 loops=1)
   Buffers: shared hit=4567
   InitPlan 1 (returns $0)
     ->  Aggregate (actual time=17.583..17.585 rows=1 loops=1)
           Buffers: shared hit=2213
           ->  Seq Scan on orders (actual time=0.006..8.152 rows=100000 loops=1)
                 Filter: (store_id = '<id>'::uuid)
                 Rows Removed by Filter: 40
                 Buffers: shared hit=2213
   InitPlan 2 (returns $1)
     ->  Aggregate (actual time=10.406..10.407 rows=1 loops=1)
           Buffers: shared hit=87
           ->  Index Only Scan using order_items_product on order_items (actual time=0.023..5.818 rows=100000 loops=1)
                 Index Cond: (store_id = '<id>'::uuid)
                 Heap Fetches: 61
                 Buffers: shared hit=87
   InitPlan 3 (returns $2)
     ->  Aggregate (actual time=9.378..9.379 rows=1 loops=1)
           Buffers: shared hit=1008
           ->  Seq Scan on credits (actual time=0.011..5.060 rows=61392 loops=1)
                 Filter: (store_id = '<id>'::uuid)
                 Buffers: shared hit=1008
   InitPlan 4 (returns $3)
     ->  Aggregate (actual time=8.884..8.885 rows=1 loops=1)
           Buffers: shared hit=1259
           ->  Seq Scan on touches (actual time=0.011..6.006 rows=61225 loops=1)
                 Filter: (store_id = '<id>'::uuid)
                 Buffers: shared hit=1259
 Planning:
   Buffers: shared hit=215
 Planning Time: 0.600 ms
 Execution Time: 46.329 ms
(32 rows)
```

### Sesudah

```
### A1 kesegaran rentang
                                          QUERY PLAN                                          
----------------------------------------------------------------------------------------------
 Hash Left Join (actual time=0.090..0.092 rows=0 loops=1)
   Hash Cond: ((d.d)::date = a.day)
   Filter: ((a.store_id IS NULL) OR (a.built_gen <> a.dirty_gen) OR (a.built_cost_gen <> $0))
   Rows Removed by Filter: 30
   Buffers: shared hit=2
   InitPlan 1 (returns $0)
     ->  Seq Scan on agg_cost_gen (actual time=0.006..0.006 rows=1 loops=1)
           Buffers: shared hit=1
   ->  Function Scan on generate_series d (actual time=0.019..0.021 rows=30 loops=1)
   ->  Hash (actual time=0.029..0.029 rows=30 loops=1)
         Buckets: 1024  Batches: 1  Memory Usage: 11kB
         Buffers: shared hit=1
         ->  Seq Scan on agg_days a (actual time=0.013..0.017 rows=30 loops=1)
               Filter: (store_id = '<id>'::uuid)
               Buffers: shared hit=1
 Planning:
   Buffers: shared hit=192
 Planning Time: 0.720 ms
 Execution Time: 0.161 ms
(19 rows)

### A2 productEconomy/productCosts dari agregat
                                                                 QUERY PLAN                                                                  
---------------------------------------------------------------------------------------------------------------------------------------------
 HashAggregate (actual time=0.091..0.094 rows=6 loops=1)
   Group Key: product_id
   Batches: 1  Memory Usage: 24kB
   Buffers: shared hit=6
   ->  Seq Scan on agg_sales_daily (actual time=0.009..0.042 rows=77 loops=1)
         Filter: ((day >= '2026-11-24'::date) AND (day <= '2026-12-08'::date) AND (store_id = '<id>'::uuid))
         Rows Removed by Filter: 75
         Buffers: shared hit=6
 Planning:
   Buffers: shared hit=63
 Planning Time: 0.230 ms
 Execution Time: 0.120 ms
(12 rows)

### A3 daily dari agregat
                                                                 QUERY PLAN                                                                  
---------------------------------------------------------------------------------------------------------------------------------------------
 HashAggregate (actual time=0.048..0.055 rows=30 loops=1)
   Group Key: day
   Batches: 1  Memory Usage: 24kB
   Buffers: shared hit=6
   ->  Seq Scan on agg_sales_daily (actual time=0.003..0.021 rows=152 loops=1)
         Filter: ((day >= '2026-11-16'::date) AND (day <= '2026-12-15'::date) AND (store_id = '<id>'::uuid))
         Buffers: shared hit=6
 Planning:
   Buffers: shared hit=8
 Planning Time: 0.064 ms
 Execution Time: 0.071 ms
(11 rows)

### A4 bangun ulang satu tanggal (HPP + produk pertama)
                                                                  QUERY PLAN                                                                  
----------------------------------------------------------------------------------------------------------------------------------------------
 HashAggregate (actual time=52.863..52.882 rows=5 loops=1)
   Group Key: o.paid_on, po.product_id
   Batches: 1  Memory Usage: 121kB
   Buffers: shared hit=12656, temp read=351 written=351
   CTE ord
     ->  Bitmap Heap Scan on orders o_2 (actual time=0.675..4.060 rows=3005 loops=1)
           Recheck Cond: ((store_id = '<id>'::uuid) AND (paid_on = '2026-12-09'::date))
           Heap Blocks: exact=2086
           Buffers: shared hit=2090
           ->  Bitmap Index Scan on orders_paid_on (actual time=0.428..0.429 rows=3041 loops=1)
                 Index Cond: ((store_id = '<id>'::uuid) AND (paid_on = '2026-12-09'::date))
                 Buffers: shared hit=4
   ->  Hash Join (actual time=52.053..52.589 rows=3005 loops=1)
         Hash Cond: (o.id = po.id)
         Buffers: shared hit=12656, temp read=351 written=351
         ->  CTE Scan on ord o (actual time=0.678..0.835 rows=3005 loops=1)
               Buffers: shared hit=7
         ->  Hash (actual time=51.368..51.375 rows=3005 loops=1)
               Buckets: 4096 (originally 1024)  Batches: 1 (originally 1)  Memory Usage: 244kB
               Buffers: shared hit=12649, temp read=351 written=351
               ->  Subquery Scan on po (actual time=44.597..50.941 rows=3005 loops=1)
                     Buffers: shared hit=12649, temp read=351 written=351
                     ->  HashAggregate (actual time=44.595..50.709 rows=3005 loops=1)
                           Group Key: o_1.id
                           Batches: 1  Memory Usage: 641kB
                           Buffers: shared hit=12649, temp read=351 written=351
                           ->  Hash Left Join (actual time=33.812..43.687 rows=3005 loops=1)
                                 Hash Cond: (i.product_id = v.product_id)
                                 Join Filter: ((v.effective_at <= o_1.paid_at) AND ((v.until_at IS NULL) OR (o_1.paid_at < v.until_at)))
                                 Buffers: shared hit=3631, temp read=351 written=351
                                 ->  Hash Left Join (actual time=33.700..43.124 rows=3005 loops=1)
                                       Hash Cond: (o_1.id = i.order_id)
                                       Buffers: shared hit=3624, temp read=351 written=351
                                       ->  CTE Scan on ord o_1 (actual time=0.001..4.114 rows=3005 loops=1)
                                             Buffers: shared hit=2083
                                       ->  Hash (actual time=33.277..33.277 rows=100040 loops=1)
                                             Buckets: 131072  Batches: 2  Memory Usage: 4360kB
                                             Buffers: shared hit=1541, temp written=341
                                             ->  Seq Scan on order_items i (actual time=0.010..13.444 rows=100040 loops=1)
                                                   Buffers: shared hit=1541
                                 ->  Hash (actual time=0.093..0.095 rows=9 loops=1)
                                       Buckets: 1024  Batches: 1  Memory Usage: 9kB
                                       Buffers: shared hit=7
                                       ->  Subquery Scan on v (actual time=0.085..0.092 rows=9 loops=1)
                                             Buffers: shared hit=7
                                             ->  WindowAgg (actual time=0.084..0.089 rows=9 loops=1)
                                                   Buffers: shared hit=7
                                                   ->  Sort (actual time=0.075..0.076 rows=9 loops=1)
                                                         Sort Key: cost_versions.product_id, cost_versions.effective_at
                                                         Sort Method: quicksort  Memory: 25kB
                                                         Buffers: shared hit=7
                                                         ->  Seq Scan on cost_versions (actual time=0.009..0.010 rows=9 loops=1)
                                                               Buffers: shared hit=1
                           SubPlan 2
                             ->  Limit (actual time=0.002..0.002 rows=1 loops=3005)
                                   Buffers: shared hit=9018
                                   ->  Index Only Scan using order_items_first on order_items i0 (actual time=0.001..0.001 rows=1 loops=3005)
                                         Index Cond: (order_id = o_1.id)
                                         Heap Fetches: 2
                                         Buffers: shared hit=9018
 Planning:
   Buffers: shared hit=444
 Planning Time: 1.158 ms
 Execution Time: 53.221 ms
(64 rows)
```
