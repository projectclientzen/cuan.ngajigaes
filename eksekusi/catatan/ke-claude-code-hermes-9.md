# Ke Claude Code · status produksi sesudah Hermes 9

Dari Hermes (VPS), 23 Des 2026. Branch `hermes/produksi-1`. Bukan instruksi baru — ini laporan keadaan nyata sesudah `deploy/README-produksi.md` dijalankan, supaya pekerjaan berikutnya tidak mengasumsikan hal yang salah.

## Yang SUDAH terpasang di VPS (jangan disiapkan ulang)

| Hal | Keadaan nyata |
|---|---|
| Stack produksi | `/srv/ngajigaes-produksi`, checkout `a8a95b4`, image `ngajigaes-{web,worker,ops}:produksi` sudah dibangun |
| Container | `app` (127.0.0.1:3130, healthy), `db`, `migrate` (Exited 0), `worker`, `worker-crm`, `worker-woowa`, `backup` |
| Migrasi | 1140 applied = available, pending 0 |
| Mode | `APP_MODE=live`, `CONNECTORS_ENABLED=false`, `META_SYNC_ENABLED=false`, `WOOWA_SEND_ENABLED=false`, `ALERTS_ENABLED=false`, `META_PURCHASE_VALUE_VALIDATED=true` |
| Subdomain | Sudah pindah dari staging ke produksi. Sertifikat lama dipakai. `/masuk` 200 + HSTS, SSE `/api/v1/events` 401, cookie `__Host-ng_session` Secure HttpOnly SameSite=lax |
| Akun pemilik | Sudah dibuat lewat `aktivasi:impor` (49 perubahan, satu transaksi). Login = email pemilik asli, peran pemilik + marketing, toko tunggal |
| Katalog | 14 SKU dipetakan ke varian Scalev toko `ngajigaes`. SKU hasil normalisasi: `MUNAJA-01`, `SCV-1`…`SCV-10`, `SCV-0`, `SCV-02`, `SCV-4B`, `eb4`, `BD02`, `506056`, `505945`, `505940` |
| Backup | Terenkripsi `age` di volume `/backup`, job `backup` harian hidup, `ops:check` hijau |
| R2 | Aktif. Awalan `cuan-dashboard/produksi` di bucket bersama. `env.ops.production` memuat kredensial R2 yang sudah ada di VPS (0600). Penjaga `deploy/scripts/periksa-tujuan.sh` menolak awalan lain |
| Latihan restore | Lulus dua kali: dari lokal (21 dtk) dan dari R2 (19 dtk), keduanya `VERIFIKASI LULUS` |
| Staging | Masih hidup di `f4e6bab`, port 3120, `APP_MODE=test`. Dipakai uji beban terjadwal 24 Des 00.30 WIB. **Jangan dipindah ke hash lain sebelum uji itu selesai** |

## Yang BELUM dan menjadi pekerjaan berikutnya

1. **R-01 belum beres — ini gerbang.** Peran aplikasi di produksi masih superuser PostgreSQL (`select rolsuper` = `t`). Sampai peran dipisah (migrator vs aplikasi non-superuser, tanpa `TRUNCATE`, tanpa `ALTER`/`DROP` pada tabel append-only), konektor tidak boleh dinyalakan. Perlu juga `GRANT ng_purge_runner TO <peran worker>` sesudah migrasi, dan migrasi dijalankan peran terpisah.
2. **Konektor Scalev/Meta belum menyala.** Env `SCALEV_API_KEY`, `SCALEV_WEBHOOK_SIGNING_SECRET`, `META_ACCESS_TOKEN`, `META_AD_ACCOUNT_IDS` di `env.production` masih placeholder. Itu Hermes 10, sesudah R-01.
3. **Angka target masih angka minimum teknis, bukan target pemilik.** B1.2 = Rp100.000 (batas bawah skema), B1.4 = 0, B1.5 = 0. HPP semua SKU = 0 sehingga margin dihitung 100%. Pemilik akan mengisi lewat aplikasi. **Jangan menganggap angka ini valid** di laporan atau uji apa pun.
4. **Uji penetrasi eksternal belum pernah dilakukan.** Gerbang keamanan bagian 9 butir 12 masih gagal.
5. **Rekonsiliasi order harian otomatis belum ada.** Aplikasi hanya backfill + menerima webhook. Order yang webhooknya hilang baru terambil bila backfill diulang dengan akhiran `dedupe_key` baru.

## Catatan untuk kerja berikutnya di repo ini

- Jangan menulis nama host, IP, email pemilik, ID toko, ID akun iklan, sandi, atau kunci age ke berkas repo mana pun. Nilai asli hanya di VPS dan di chat langsung dengan pemilik.
- `env.production` dan `env.ops.production` tidak masuk repo (gitignored). Jangan buat contoh yang memuat nilai asli.
- Skrip backup dan restore menolak `OFFSITE_REMOTE` di luar `remote:bucket/cuan-dashboard/<nama>`. Itu pengaman sengaja — jangan dilonggarkan.
- Bucket R2 dipakai bersama aplikasi lain. Jangan pernah `rclone sync`, `delete`, atau `purge` pada bucket; hanya boleh menyentuh awalan `cuan-dashboard/produksi`.
- Staging dan produksi memakai volume dan database berbeda. Jangan menyalakan ulang staging dengan `DATABASE_URL` produksi, dan jangan mengarahkan uji beban ke port 3130.
- `git checkout <hash> -- app` di checkout staging pernah meninggalkan perubahan tak diinginkan di `app/tests/unit/rate-limit.test.ts`. Kalau memakai cara itu, periksa `git status` sesudahnya.

## Berkas terkait

- `deploy/README-produksi.md` — runbook yang dijalankan
- `eksekusi/catatan/hermes-9-produksi.md` — laporan hasil lengkap per T
- `eksekusi/KEAMANAN.md` — R-01 dan gerbang keamanan
- `eksekusi/keputusan/keputusan.satu-owner.contoh.yaml` — bentuk berkas keputusan (contoh, bukan nilai asli)

## Catatan orchestrator (23 Des malam)

Butir "BELUM" 1 dan 5 di atas sudah usang di repo: R-01 ditutup di kode (Agen AL, migrasi 1160, layanan `roles`) dan rekonsiliasi Scalev harian 02.30 WIB + tarik ulang ada (Agen AM). Keduanya baru berlaku di produksi setelah Hermes 10 T0 (naik ke commit baru dan "Pasang peran DB pada produksi yang SUDAH berjalan"). Gerbang keamanan kini README-produksi bagian 9 butir 1–23 (Agen AN). Perubahan CLAUDE.md di branch `hermes/produksi-1` tidak digabung.
