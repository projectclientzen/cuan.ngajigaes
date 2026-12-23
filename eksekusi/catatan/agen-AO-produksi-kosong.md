# Agen AO: halaman galat di produksi kosong

Branch `agen/produksi-kosong`, dari `aea36e9`.

## Penyebab

Direproduksi lokal (`APP_MODE=live`, database kosong, peran terpisah): log web `⨯ Error: Konektor live belum dikonfigurasi.`, semua halaman sesudah masuk berstatus 500. Log produksi (digest 1435389207) belum dibandingkan.

1. `createLiveRepository()` selalu melempar galat, dan layout memanggilnya di setiap halaman. Jalur baca mode live belum pernah disambung.
2. Di belakangnya: pemuatan data memanggil state demo (melempar di live), dan periode dipaku 16 Nov sampai 15 Des 2026.
3. Bug kedua: simpan target gagal `permission denied for table monthly_plans`. `SELECT ... FOR UPDATE` butuh hak UPDATE yang dicabut migrasi 1160. Ini mengenai halaman Target dan impor B1.2 oleh peran worker.

## Perbaikan

- Repository live membaca PostgreSQL tanpa fixture. Iklan dari tabel sinkron Meta, tugas dan pipeline dari tabel asli. Yang belum ada tampil kosong.
- Mode live: periode bawaan bulan berjalan sampai hari ini (WIB), pilihan "Bulan ini", "7 hari terakhir", "Hari ini". Tanggal paling awal yang bisa diminta 1 Jan 2025. Demo dan test tidak berubah.
- Banner "Belum ada data. Hubungkan Scalev di Pengaturan > Integrasi" sampai Scalev pernah sinkron.
- Kontrol dan teks simulasi tidak tampil di live.
- `plans.ts` tidak lagi memakai `FOR UPDATE`; tabrakan versi ditahan unique index.

## Lanjutan: data asli harus terbaca

Setelah halaman tidak galat, masih ada jalur yang membuang data asli di live. Semua sudah diperbaiki:

- Saran iklan hanya dihitung untuk tanggal fixture (16 Nov sampai 15 Des 2026). Kini memakai jendela data berjalan.
- Evaluasi dan frekuensi iklan dipaku ke 1–15 Des. Live: rentang yang berakhir minimal 8 hari lalu, frekuensi dari laporan periode Meta untuk rentang persis (saat ini dan pembanding).
- Materi eksperimen dan keputusan saran tidak bisa menaut ke iklan di live (daftar iklan dipaksa kosong).
- Target dan pagu iklan repository live dibaca dari `monthly_plans` versi terbaru bulan WIB berjalan; belum diisi = 0.
- Teks "data sintetis", "estimasi simulasi" dan "di data simulasi" tidak tampil di live.

Bukti: `tests/integration/repo-live-pg.test.ts` (DB tanpa seed, `APP_MODE=live`): 1 order lunas Rp150.000, insight Meta Rp50.000 hari ini dan Rp70.000 10 hari lalu (lewat `runDailySync` dengan sumber tiruan), target Rp30.000.000. Ringkasan, layar Iklan dan saran menampilkan angka itu.

## Untuk Hermes

Tidak ada migrasi baru dan tidak ada GRANT baru. Naik ke commit baru dengan env yang sama (`$DC` seperti di README-produksi):

```
git fetch && git checkout <commit>
$DC build
$DC up -d
```

Sesudahnya:

1. Pemilik membuka Ringkasan, Keuangan, Target, Iklan dan Pengaturan. Harus tampil tanpa halaman galat.
2. Buka halaman Target. Bila bulan berjalan "belum diatur" atau angkanya sementara, pemilik mengisi di sana.
3. Bila masih galat: kirim `$DC logs --since 10m app`.

Halaman tetap kosong selama `CONNECTORS_ENABLED=false` dan `META_SYNC_ENABLED=false`. Data Meta masuk sesudah keduanya `true`, token `META_ACCESS_TOKEN`, `META_GRAPH_VERSION` dan `META_AD_ACCOUNT_IDS` terisi, dan akun iklan didaftarkan di Pengaturan > Integrasi.

Penilaian fatigue baru jalan sesudah sinkron harian berumur 14 hari (frekuensi diambil per jendela 7 hari, `META_RECHECK_DAYS=7`). Sebelum itu saran lain tetap dihitung.

## Putaran 3 (branch `agen/produksi-kosong-2`)

Dari `main-g5fjx8` 15eb13e, membawa 963ef6c yang belum ikut digabung.

- `tests/integration/repo-live-pg.test.ts`: jam dikunci 15 Feb 2027. 1 order lunas, insight Meta lewat sinkron, `monthly_plans`. Angka persis: omzet 150.000, belanja 120.000, gross profit 30.000, ROAS 1,25, target (dasar omzet dan gross profit).
- E2E `test:e2e:live-kosong`: sesudah jelajah kosong, `isi.ts` memasukkan 1 order, 1 akun iklan dan 1 insight lewat peran web/worker. Ringkasan menampilkan Rp150.000, Rp50.000, Rp100.000 dan target Rp25.000.000; Iklan menampilkan belanja Rp50.000.
- Kalimat "Contoh memakai ID iklan..." di layar Iklan tidak tampil di live.

Perlu keputusan pemilik: di live, hari berjalan dihitung sebagai hari yang sudah selesai pada target (`currentMonth` di `server/month.ts`, aturan lama untuk jam demo 23.59). Akibatnya "perlu per hari" memakai sisa hari mulai besok. Belum diubah.

## Belum diverifikasi

- Order dan belanja dari akun asli. Mode live berisi data baru diuji dengan data tiruan di tabel asli. Cocokkan angka pertama dengan dasbor Scalev dan Ads Manager sesudah konektor menyala.
- Peran selain pemilik pada database kosong.
