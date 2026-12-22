# T5 · Kebersihan data VPS (tanpa branch, laporan saja)

20 Des 2026 · Tanpa branch — inventaris + usulan + izin. Tidak ada perubahan eksekutif dilakukan.

## 1. Database di cluster lokal `127.0.0.1:54329`

| Database | Ukuran | Isi nyata | Data pribadi |
|---|---|---|---|
| `ngajigaes_dev` | 7,5 MB | kosong (tanpa tabel publik) | — |
| `ngajigaes_meta_live` | 29 MB | Scalev lama: 7.549 order, 6.173 kontak, 248 baris insight | `contacts.display_name` = nama pelanggan Scalev asli · `stores.name` · `users.display_name` |
| `ngajigaes_meta_v2` | 19 MB | validasi Meta branch 2: 1.035 order seed, 500 kontak, 1.558 insight | kontak/order **sintetis** (seed-test); insight Meta nyata (ad_id + spend) |
| `ngajigaes_meta_v3` | 18 MB | validasi Meta branch 3 (akun 02b): 1.035 order seed, 500 kontak, 340 insight | kontak/order **sintetis**; insight Meta nyata (ad_id + spend + reach/frequency) |
| `ngajigaes_test` | 18 MB | unit/integrasi: 1.035 order seed, 500 kontak, 180 insight simulasi | sintetis |

Catatan penting:
- Tidak ada kolom `phone`, `email`, `address`, `wa`, `whatsapp`, `nama`, `alamat` di tabel publik mana pun. Satu-satunya data pribadi adalah **nama** (`contacts.display_name`, `users.display_name`, `stores.name`) di `ngajigaes_meta_live`.
- `ad_accounts.name`, `ad_campaigns.name`, `ads.name`, dsb memuat **nama iklan/kampanye asli** (termasuk `Reseller | Zainul Haqq-02b | HKO-9802`) — bukan data pribadi, tapi tetap sensitif sebagai jejak akun.
- `ad_insights` memuat `ad_id` asli Meta (18 digit) di v2/v3.

## 2. Usulan ke pemilik

1. **Hapus `ngajigaes_meta_live`** — satu-satunya yang memuat nama pelanggan Scalev asli (7.549 order). Sudah tidak dipakai (diganti `ngajigaes_meta_v3`). Turunkan dulu (`pg_dump` ke arsip terenkripsi age di luar repo) sebelum drop, atau langsung drop bila data sudah tidak diperlukan. **TIDAK boleh menjadi staging, TIDAK boleh disalin** ke lingkungan lain.
2. **Pertahankan `ngajigaes_meta_v3`** (hasil validasi final, akun 02b) sebagai bukti sementara, sampai laporan diterima pemilik, lalu hapus bersama `v2` bila buktinya sudah cukup di file `eksekusi/bukti-ops/`.
3. **`ngajigaes_meta_v2`** bisa dihapus setelah laporan T2 diterima (redundan dengan v3).
4. **`ngajigaes_test`** — pertahankan (dipakai gate unit/integrasi; data sintetis).
5. **`ngajigaes_dev`** — kosong; pertahankan atau drop, tidak berpengaruh.

## 3. Izin env + kebocoran

- `/root/.hermes/.env` — `-rw-------` (600) ✓. Di luar folder repo.
- `app/.pgdata/meta-live.env` — `-rw-------` (600) ✓. Tidak ter-track git.
- `git status` bersih dari berkas env; `git ls-files | grep -iE '.env|meta-live'` hanya mengembalikan `app/.env.example` (placeholder `GANTI_`, tanpa token asli) — aman di commit.
- `git grep` untuk `sk_`, `EAA`, Bearer, `act_<10+ digit>` di HEAD: bersih (satu-satunya hit = token palsu dalam `meta-domain.test.ts`).

## 4. Status

**Menunggu keputusan pemilik** — usulan hapus `ngajigaes_meta_live` (data pribadi Scalev) dan `ngajigaes_meta_v2` perlu persetujuan. Tidak ada DB yang dihapus dalam tugas ini.