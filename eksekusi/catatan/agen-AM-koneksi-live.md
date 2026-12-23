# Agen AM · koneksi live dari UI dan rekonsiliasi harian

Cabang `agen/koneksi-live` dari `main-g5fjx8` (`78f33b5`). Kerja dan uji lokal. Tanpa jaringan penyedia, kunci nyata atau deploy.

Prosedur: [OPERASI.md](../OPERASI.md) bagian 15.

## Perubahan

- Migrasi `1170_koneksi_ui.sql`: `connections.enabled`, `sync_runs.result` (hanya menambah).
- API (izin `settings.read` / `settings.write`, pemilik): `GET integrations/connections`, `PUT integrations/scalev`, `PUT integrations/meta-accounts`, `POST integrations/scalev/sync` (kelas batas impor). Panel baru di Pengaturan.
- Worker: rekonsiliasi 02.30 WIB per koneksi Scalev live; antrean `reconcile` punya putaran sendiri.
- Alarm `rekonsiliasi.<toko>`. Ambang sumber diam 24 jam menjadi 26 jam, agar run harian tidak memicu alarm sesaat sebelum jam 02.30.
- Klien baca Scalev: daftar dan detail order dicoba sampai 4 kali pada 429/5xx; basis URL bawaan `https://api.scalev.com/v3`.

## Keputusan yang diambil

- **Referensi rahasia dibatasi `env:SCALEV_*`.** Tanpa batas ini, pemilik (atau sesi yang dibajak) bisa menunjuk `env:SESSION_SECRET` sebagai kunci API, lalu aplikasi mengirimnya ke Scalev.
- **Token Meta tidak bisa dipilih:** selalu `env:META_ACCESS_TOKEN`, satu koneksi Meta untuk semua akun. Daftar izin `META_AD_ACCOUNT_IDS` tetap berlaku; UI hanya menampilkan terdaftar atau tidak.
- **Toko = toko sesi.** Tidak ada pilihan toko di form; ganti toko lewat menu profil.
- **Satu koneksi live ber-webhook** dijaga di aplikasi (kunci advisory), bukan indeks database, agar perilaku 409 pada data lama tetap ada.
- **Tarik ulang berjenis `backfill`**, jadi tidak pernah membuat pesan pascapembelian.
- **Simulasi** tidak menyimpan referensi kunci API (aturan database).
- **Selisih** tidak menghitung order yang hanya berubah fee-nya.

## Batas dan yang belum diuji

- Belum diuji terhadap Scalev atau Meta nyata. Lama run dan batas permintaan Scalev belum diketahui.
- Cek ulang fee dibatasi 200 order per malam.
- Antrean `reconcile` memakai ambang macet dan tertunda 6 jam (satu konstanta di `ops/checks.ts`), jadi pekerjaan reconcile yang sungguh macet baru terlihat setelah 6 jam. Gagal dan mati tetap langsung.
- `deploy/README-produksi.md` bagian 8 masih memakai SQL manual dan menyebut rekonsiliasi harian belum ada. `deploy/**` di luar batas tugas; OPERASI bagian 15 yang berlaku.
- Bila worker dijalankan lebih dari satu, pekerjaan yang berjalan lebih dari 5 menit bisa diambil ulang (perilaku antrean lama). Penerapan order idempoten.
- Akun iklan baru bernama "Akun iklan <4 digit>", zona `Asia/Jakarta`, mata uang IDR sampai sinkron pertama. Akun bermata uang lain akan gagal validasi.
- Akun iklan tidak bisa dilepas dari toko lewat UI, hanya dimatikan.

## Hasil uji

Dijalankan 23 Des 2026 pada container kerja (PostgreSQL lokal, Chromium bawaan lewat config sementara yang tidak di-commit).

| Uji | Hasil | Basis |
|---|---|---|
| lint, typecheck, build | lolos | |
| `npm test` | 864 lolos | 863 |
| `npm run test:integration` | 522 lolos | 514 |
| e2e demo | 176 lolos, 7 dilewati | 175 + 7 |
| e2e P4 | 14 lolos | 13 |

Pengaturan diperiksa lewat screenshot 1440 dan 390 px: tanpa scroll horizontal, form dan status terbaca.

**Setelah merge `main-g5fjx8` (`a8a95b4`, paket produksi Agen AK):** lint, typecheck, build lolos; `npm test` 884; integrasi 526; e2e demo 176 lolos, 7 dilewati; e2e P4 14. Agen AL (migrasi 1160, peran `ngajigaes_app`) belum ada di main saat merge, jadi hak akses dua kolom baru belum diuji dengan peran itu.
