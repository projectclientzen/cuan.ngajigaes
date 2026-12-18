# Catatan Agen K · Fase A (A2 alarm, A3 retensi, A6 U04, A7 seed telepon dan jalur live)

Branch `agen/faseA-ops` dari `main-g5fjx8` (205c772). Tanpa konektor asli, deploy, DNS, pesan atau email nyata. Migrasi baru hanya 0920, 0921, 0922 (rentang 0920–0939); migrasi lama tidak diubah. `STATUS.md` dan `UJI.md` tidak disentuh (orchestrator). `bukti/` lama dipulihkan dengan `git checkout -- bukti/` setelah e2e; bukti baru di `bukti/faseA-ops/` (1440 dan 390).

## Cara menjalankan

```sh
cd app && npm ci && npm run db:up
export DATABASE_URL=$(cat .pgdata/database-url)
npm run db:migrate && npm run db:seed:test
npm run db:seed:woowa            # A7: telepon sintetis (berizin, tanpa izin, opt-out, ganda, belum terverifikasi)
npm run worker                   # alarm tiap 5 menit, retensi harian 03.00 WIB, detak proses
npm run ops:alerts               # satu putaran alarm manual (OPS_ALERTS_DRY=1 = hanya rencana)
npm run dev                      # demo: /pengaturan (panel Alarm, Retensi data, Permintaan data), /kontak/<id>
```
Playwright di cloud memakai `pw.cloud.config.ts` sementara (tidak di-commit).

## A6. U04 `woowa.test.ts` yang pernah gagal sekali

**Akar masalah: cacat asumsi urutan di tes, bukan di pengendali.** Tes "STOP menghentikan sisa antrean semua kampanye dan alur" memilih korban STOP dari kontak dengan `contact_id` terkecil di antrean. Dua kampanye mengantre ke kontak yang sama, dan pengendali memilih pesan berikutnya dengan `order by priority, not_before, created_at, id` di mana `id` adalah UUID acak. Pada sebagian run kampanye A sudah mengirim ke kontak itu sebelum tes memanggil STOP, sehingga `expect(sentTo.has(victim)).toBe(false)` gagal. Reproduksi: 2 dari 7 run sebelum perbaikan (salinan tes dengan log menunjukkan urutan kirim berbeda per run).

**Perbaikan** (`c20a343`): korban dipilih dari pesan antre yang nomornya belum pernah dikirimi (`sentKeys` dari perekam transport), dan asersi memeriksa `sentKeys.has(phoneDestKey(victim))`. Tidak ada timeout dinaikkan, tidak ada skip.

**Bukti stabil**: lihat bagian hasil di bawah (20x `woowa.test.ts`, 3x suite integrasi penuh).

## A2. Alarm aktif ke pemilik

- **Domain murni** `src/domain/alerts.ts`: konfigurasi (zod strict; `recipient_ref` dan `token_ref` wajib berbentuk `secret_ref`, nilai mentah ditolak), perencana `planAlerts` (fire, repeat, resolve, suppressed), teks alarm.
- **Kanal** `src/server/alerts/notifier.ts`: `AlertNotifier` dengan `RecordingNotifier` (bawaan, satu-satunya di demo/test), `LockedEmailNotifier`, `LockedTelegramNotifier` (tanpa kode jaringan; dibuktikan tes seperti WooWa: baca sumber + spy `fetch/http/https/net/tls`). Terbuka hanya bila `APP_MODE=live`, `ALERTS_ENABLED=true`, `CONNECTORS_ENABLED=true` dan pemilik sudah memilih kanal; flag dipaksa mati di demo/test.
- **Sumber alarm**: `src/server/ops/checks.ts` (dipindah dari `scripts/lib/ops.ts`, yang kini mengekspor ulang): antrean Scalev/Meta/CRM/WooWa macet atau dead, inbox tertahan, Meta terlambat, akses Meta gagal, token alur gagal, pesan `sending`/`unknown` macet, henti darurat WooWa, detak proses basi (`ops_heartbeats`), backup terbaru terlalu lama (`OPS_BACKUP_DIR`).
- **Penyimpanan** (migrasi 0920): `ops_settings` (nilai berversi + `decision` proposed/decided), `ops_heartbeats`, `alert_state` (satu baris per kunci), `alert_events` (riwayat; `delivery` recorded/sent/failed/suppressed).
- **Worker** `workers/ops.ts`: job `outbox:ops.alerts` per slot 5 menit (dedupe per slot, aman banyak proses), kunci advisory `ngajigaes:alerts`, detak worker utama, CRM dan WooWa tiap 30 detik. CLI `npm run ops:alerts`.
- **API**: `GET /api/v1/alerts` (settings.read), `PUT /alerts/config` dan `POST /alerts/evaluate` (settings.write, MFA segar). Respons tanpa alamat, token atau data pelanggan.
- **UI**: panel "Alarm ke pemilik" di Pengaturan (alarm aktif, riwayat, "Evaluasi sekarang", label "Usulan, menunggu keputusan pemilik"). Demo mengevaluasi saat halaman dibuka dari simulasi Meta tertunda.

## A3. Retensi data pribadi dan hapus data pelanggan

- **Domain** `src/domain/retention.ts`: 9 jenis, nilai usulan dan batas bawah (tabel di `OPERASI.md` bagian 11). Skema menolak nilai di bawah batas bawah.
- **Pembersih** `src/server/privacy/retention.ts`: idempoten, dry-run dengan WHERE yang sama, satu transaksi per kelompok 5.000 baris, kunci advisory `ngajigaes:retention`, audit `retention.purge` per jenis yang menghapus dan `retention.dry_run`, detak `retention`. Job `outbox:ops.retention` harian 20.00 UTC; `live-retention` (change_outbox) kini terdaftar di `workers/index.ts`.
- **Append-only tetap utuh** (migrasi 0921): DELETE pada `audit_log`, `message_events`, `message_attempts` hanya lolos di dalam transaksi yang menyalakan `ng.retention_purge` (set_config lokal transaksi); UPDATE tidak pernah lolos. `consent_log` dan `message_blocks` tidak disentuh sama sekali (bukti izin dan opt-out).
- **Koreksi dan hapus** `src/server/privacy/erase.ts` + `POST /api/v1/privacy/requests`: izin baru `privacy.manage` (pemilik saja, MFA segar 10 menit, tidak ada untuk akun terbatas produk), alasan minimal 10 karakter. Hapus: nama, nilai identitas, `external_id`, catatan dan judul tugas, alasan kalah, alasan pindah tahap (migrasi 0922: hanya kolom `reason` boleh dikosongkan di `stage_history`, dengan bendera `ng.privacy_scrub`), `pay_ref` dan `recovery_ref`, konteks pesan, payload event mentah yang memuat ID pelanggan atau order (hanya event yang sudah selesai). Dipertahankan: baris order dan semua angka keuangan, `consent_log` (ditambah baris cabut `data_erasure`), dan, bila kontak sudah opt-out, blokir nomor lewat hash. Idempoten (permintaan ulang `already: true`, tidak ada baris baru). Pesan antre dibatalkan. Tercatat di `data_subject_requests` dan `audit_log` tanpa nilai data pribadi. Versi demo di `crm/demo.ts` (dalam memori).
- **Putusan perilaku**: nomor hanya diblokir lewat hash bila kontak SUDAH opt-out sebelum dihapus. Kontak yang tidak pernah opt-out tidak diblokir; nomornya hilang dari sistem sehingga tidak bisa dikirimi, dan bila nomor itu kembali sebagai kontak baru tidak ada izin (tidak masuk audiens pemasaran).
- **UI**: panel "Retensi data pribadi" (nilai vs usulan, label menunggu keputusan pemilik, pratinjau dry-run, dialog ubah masa simpan) dan "Permintaan data pelanggan" di Pengaturan; tombol dan dialog "Koreksi atau hapus data" di detail kontak (pemilik saja).

## A7. Seed telepon dan jalur live

- `npm run db:seed:woowa` (`scripts/seed-woowa.ts`, `scripts/lib/seed-phones.ts`): 10 nomor sintetis 0812 0000 01xx pada kontak tanpa nomor dan tanpa izin: 3 berizin, 2 tanpa izin, 2 opt-out (izin dicabut + blokir `message_blocks`), 2 nomor ganda (dua kontak, format berbeda, satu `dest_key`), 1 belum terverifikasi. Idempoten; menolak `APP_MODE=live`. Nilai nomor terenkripsi, tidak ada nomor mentah di tabel.
- `tests/integration/live-mati-pg.test.ts`: `loadEnv` live menolak tiap rahasia yang kurang dan `NODE_ENV=production` tanpa `APP_MODE`; worker live tanpa `DATABASE_URL` gagal mulai; nomor tujuan live tanpa `IDENTITY_KEY` ditolak; transport WooWa live dengan kirim mati tetap perekam; worker live sungguhan dijalankan terhadap DB uji dengan semua konektor mati: nol panggilan `fetch/http/https/tls`, pekerjaan konektor gagal aman (`last_error` konektor dimatikan), pekerjaan lain tetap selesai, detak mencatat `mode: live`, tidak ada riwayat alarm `sent`, tidak ada pesan keluar.

## Nilai usulan yang menunggu keputusan pemilik

| Keputusan | Nilai usulan | Di mana tampil |
|---|---|---|
| B5 kanal alarm | perekam (hanya riwayat); email atau Telegram terkunci sampai dipilih | Pengaturan > Alarm ke pemilik, label "Usulan, menunggu keputusan pemilik" |
| B5 ambang alarm | tingkat kirim kritis, jeda ulang 360 mnt, pantulan 15 mnt, kirim pulih ya, evaluasi tiap 5 mnt, backup maks 26 jam, detak basi 3 mnt | idem |
| B4 masa simpan | webhook 30 hari, inbox 365, live 7, riwayat pesan 365, telepon tidak aktif 730, audit 730, ekspor 7, pekerjaan 30, alarm 180 | Pengaturan > Retensi data pribadi |

Keduanya tetap `proposed` di `ops_settings` sampai pemilik menyimpan (menjadi `decided` dengan audit).

## File bersama yang disentuh

`src/domain/permissions.ts` (izin `privacy.manage`), `src/server/env.ts` (`ALERTS_ENABLED`), `src/server/crm/demo.ts` (hapus data demo), `src/types/ops.ts` (baru), `workers/index.ts`, `workers/crm.ts`, `workers/woowa.ts` (detak), `workers/ops.ts` (baru), `scripts/lib/ops.ts` dan `scripts/ops-check.ts` (dipindah ke `src/server/ops/checks.ts`), `package.json` (`ops:alerts`, `db:seed:woowa`), `.env.example`, `eksekusi/OPERASI.md` (bagian 5, 10, 11), `tests/unit/auth-akses.test.ts`, halaman Pengaturan dan detail kontak. Tidak menyentuh `src/domain/saran.ts`, produk, grafik, rekonsiliasi Meta atau migrasi 0900–0919.

## Masih simulasi atau belum ada

- Email dan Telegram tidak punya kode jaringan; belum diuji ke penyedia. Kanal belum diputuskan pemilik (B5).
- Retensi hanya teruji pada PostgreSQL uji lokal dengan data sintetis; angka masa simpan belum diputuskan pemilik (B4) dan belum ditinjau secara hukum (UU PDP).
- Backup lama tetap memuat data sebelum dihapus; pemulihan harus mengulang permintaan hapus (`data_subject_requests`).
- Hapus data hanya pada satu toko per permintaan; tidak ada hapus massal atau lintas toko.
- Enforcement MFA segar untuk `privacy.manage` memakai mekanisme umum `requirePermission` (diuji untuk izin sensitif lain dan daftar sensitif di `auth-akses.test.ts`); tes integrasi khusus rute privasi dengan sesi MFA belum ada.
- Demo tidak menyimpan data jangka panjang, jadi pembersih retensi tidak berjalan di demo (pratinjau selalu 0).
