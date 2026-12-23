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

## Belum diverifikasi

- Mode live dengan order dan belanja iklan nyata. Kueri order dan iklan sama dengan yang diuji di mode test, tetapi belum dijalankan sebagai live berisi data. Cocokkan angka pertama sesudah Scalev dan Meta menyala.
- Peran selain pemilik pada database kosong.
