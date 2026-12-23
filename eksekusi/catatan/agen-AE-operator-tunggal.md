# Agen AE: operator tunggal, reset MFA darurat, PWA dan pita alarm

Branch `agen/operator-tunggal`, dari `main-g5fjx8` `9b5ef2c`. Migrasi `1120`.

## Yang berubah

1. **Rekonsiliasi Meta.** Pembuat boleh menyatakan "cocok" sendiri bila dialah satu-satunya pengguna aktif yang berhak meninjau akun iklan itu (izin `ads.reconcile.review` pada toko yang tertaut). Permintaan wajib membawa `mfa_code`. Kode diperiksa paling akhir, jadi penolakan karena selisih atau data berubah tidak menghabiskannya. Audit `self_review: true`. Mode demo tidak berubah (punya dua akun keuangan).
2. **`npm run ops:mfa-reset -- --email <login>`.** Lihat OPERASI bagian 9.
3. **Telegram dibatalkan** (ralat B5.1: pemilik jarang memakai Telegram dan memilih cek dashboard lewat HP). Kode yang sudah di-push dikembalikan; `LockedTelegramNotifier` tetap terkunci, tanpa host `api.telegram.org`.
4. **PWA.** `src/app/manifest.ts`, `public/sw.js`, `public/offline.html`, `public/icons/` (dari `public/ngajigaes.svg`), `src/components/PwaRegister.tsx`. Service worker hanya aktif di build produksi.
5. **Pita alarm.** `src/components/shell/AlarmBanner.tsx` di `AppShell`, teksnya di `src/domain/alarm-strip.ts` (tanpa `zod`, karena CSP melarang `eval`). Membaca `GET /api/v1/alerts?peek=1`, yang di demo tidak menulis riwayat. Tambahan di luar permintaan: pita juga memberi tahu bila pemeriksaan alarm berhenti (worker mati).
6. **Coba ulang alarm** (dipertahankan atas permintaan orchestrator). Alarm yang gagal kirim tidak lagi dianggap sudah diberitahukan: dicoba lagi 15 menit kemudian. Saat ini hanya berpengaruh bila kanal terkunci dipilih di Pengaturan.

## Belum dikerjakan atau belum diuji

- Tidak ada pemberitahuan di luar aplikasi. Alarm kritis baru terlihat saat MZ membuka aplikasi.
- PWA diperiksa di Chromium (manifest, installability lewat CDP, service worker, offline, lebar 390 dan 1440). Belum dipasang di HP fisik; iPhone/Safari belum diuji.
- Panel Pengaturan > Alarm masih berlabel "menunggu keputusan pemilik (B5)". Tidak diubah: mengubah status keputusan di luar tugas ini.
- `tests/unit/aktivasi.test.ts` gagal satu tes sejak `9b5ef2c`: tabel "Jawaban MZ" di `KEPUTUSAN-B1-B5.md` mengulang ID butir yang dibaca tes. Sudah gagal di basis, tidak diubah.
