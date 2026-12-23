# Agen AK: paket pemasangan produksi

Branch `agen/paket-produksi` dari `f7b2abd`. Tanggal 23 Des 2026. Tidak ada deploy, jaringan ke penyedia asli, atau kunci nyata.

Susulan (sesudah merge `main-g5fjx8` 78f33b5): R2 bukan gerbang produksi (backup terenkripsi lokal dulu, R2 di README bagian 10); `META_PURCHASE_VALUE_VALIDATED=true` di contoh env produksi; `id_scalev` divalidasi dan wajib di live. Sesudah `affcb80`: R2 memakai bucket dan token bersama, awalan `cuan-dashboard/produksi`.

Urutan untuk Hermes: [deploy/README-produksi.md](../../deploy/README-produksi.md).

## Yang berubah

| Hal | Berkas |
|---|---|
| Stack produksi terpisah (`ngajigaes-produksi`, `127.0.0.1:3130`, batas CPU/RAM, tanpa seed) | `deploy/docker-compose.production.yml`, `deploy/env.production.example`, `deploy/env.ops.production.example`, `deploy/nginx/host-production.conf.example` |
| `gen-env-staging.sh production` membuat env produksi dengan rahasia acak | `deploy/scripts/gen-env-staging.sh`, `.gitignore`, `Dockerfile.dockerignore` |
| Live menolak start tanpa `IDENTITY_KEY` atau dengan nilai contoh; proses web keluar (dulu tetap hidup dan menjawab 500) | `app/src/server/env.ts`, `app/src/instrumentation.ts` |
| `id_scalev` harus berpola ID toko Scalev; impor live menolak toko tanpanya | `app/scripts/aktivasi/{skema,jalankan}.ts`, `app/src/server/scalev/read-client.ts` |
| `OFFSITE_REMOTE` kosong = backup terenkripsi lokal (retensi 14/8/12 di `/backup`); tujuan di luar `cuan-dashboard/` atau root bucket ditolak. Berlaku juga untuk staging | `deploy/scripts/{backup-offsite,restore-offsite,periksa-tujuan}.sh`, `env.ops*.example`, `deploy/latihan/*` |
| Impor satu pemilik dengan login email; live menolak akun `.test`/`.example` | `app/scripts/aktivasi/{skema,rencana,jalankan}.ts`, `eksekusi/keputusan/keputusan.satu-owner.contoh.yaml` |

## Keputusan agen

- Login boleh berupa email, karena pemilik diminta memakai email asli.
- Bila hanya satu pengguna, aturan dua orang untuk uang dan pemilik cadangan tidak diwajibkan. Rekonsiliasi Meta ditinjau sendiri dengan kode MFA baru dan tercatat di audit. Dua pengguna atau lebih: aturan lama berlaku.
- Skrip env staging dipakai ulang dengan argumen `production`, bukan disalin.

## Hasil uji (mesin lokal)

| Uji | Hasil |
|---|---|
| lint, typecheck | lulus |
| `npm test` | 883 lulus |
| `test:integration` | 517 lulus |
| build | lulus (2 peringatan Turbopack "dynamic filesystem access") |
| e2e demo | 175 lulus, 7 dilewati |
| e2e P4 | 13 lulus |
| `docker compose config` produksi dan produksi + egress | lulus |
| Latihan backup di stack produksi uji: lokal saja, lalu pindah ke S3 tiruan dengan awalan `cuan-dashboard/produksi` | terenkripsi, alarm ok, restore `VERIFIKASI LULUS`, root bucket ditolak |

Klon bersih dari origin (`9090426`): `npm ci`, lint, typecheck, unit 883, integrasi 517 lulus. Sebelumnya `keputusan.satu-owner.contoh.yaml` terabaikan `.gitignore` dan tidak ter-commit.

Latihan lokal runbook (Docker, penyimpanan S3 tiruan, data sintetis): stack sehat, hanya app membuka port, tiga worker tanpa jalan keluar, impor satu pemilik, sandi sementara, cookie `__Host-` + `Secure`, kunci age di `/dev/shm`, backup terenkripsi, restore `VERIFIKASI LULUS`, blok SQL bagian 8 (di-rollback), tidak ada rahasia di log atau image.

## Celah yang belum ditutup

0. Sampai R2 terpasang, VPS hilang = backup hilang (risiko diterima pemilik). Alarm umur backup tidak membedakan salinan lokal dari R2.
1. **R-01**: aplikasi masih superuser PostgreSQL. `KEAMANAN.md` bagian 6 melarang konektor menyala sebelum ini beres. Perlu tugas tersendiri (peran aplikasi terpisah dari peran migrasi).
2. Tidak ada rekonsiliasi order Scalev harian otomatis. Webhook yang hilang baru terambil bila backfill diulang manual.
3. Tidak ada UI atau CLI untuk membuat koneksi live dan akun iklan; runbook memakai SQL.
4. Alarm umur backup hanya tampil di aplikasi; tidak ada kanal luar.
5. Container web punya jalan keluar internet (jaringan `edge`, dibutuhkan untuk publikasi loopback dan tombol sinkron katalog).
6. Skrip `deploy/latihan/*` disesuaikan ke awalan baru tetapi tidak dijalankan ulang. Env staging di VPS yang `OFFSITE_REMOTE`-nya di luar `cuan-dashboard/` akan ditolak sampai diubah.

## Yang harus dibuktikan Hermes di VPS

1. 5 situs produksi lain sehat sebelum dan sesudah tiap reload nginx.
2. `nginx -t` lulus, header dan cookie lewat domain, `/api/v1/events` 401 cepat, port tertutup dari luar.
3. Akun pemilik dibuat (butuh email, toko, target B1, produk B3.1 dari pemilik), pemilik ganti sandi dan daftar MFA.
4. Backup lokal terenkripsi, restore `VERIFIKASI LULUS`, kunci diterima pemilik, lalu `shred -u`. R2 dan restore dari R2 menyusul (wajib sebelum WhatsApp).
5. Konektor tetap mati sampai gerbang bagian 9 terisi, termasuk R-01.
