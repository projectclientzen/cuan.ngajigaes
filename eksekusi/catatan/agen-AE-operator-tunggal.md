# Agen AE: operator tunggal, reset MFA darurat, alarm Telegram

Branch `agen/operator-tunggal`, dari `main-g5fjx8` `9b5ef2c`. Migrasi `1120`.

## Yang berubah

1. **Rekonsiliasi Meta.** Pembuat boleh menyatakan "cocok" sendiri bila dialah satu-satunya pengguna aktif yang berhak meninjau akun iklan itu (izin `ads.reconcile.review` pada toko yang tertaut). Permintaan wajib membawa `mfa_code`. Kode diperiksa paling akhir, jadi penolakan karena selisih atau data berubah tidak menghabiskannya. Audit `self_review: true`. Mode demo tidak berubah (punya dua akun keuangan).
2. **`npm run ops:mfa-reset -- --email <login>`.** Lihat OPERASI bagian 9.
3. **Telegram.** `src/server/alerts/telegram.ts`, form "Atur kanal" dan "Kirim uji" di Pengaturan > Alarm, `POST /api/v1/alerts/test`.
4. **Coba ulang alarm.** Sebelumnya alarm yang gagal kirim dianggap sudah diberitahukan dan diam 6 jam. Sekarang dicoba lagi 15 menit kemudian.

Tes lama `tests/unit/alerts.test.ts` diubah karena kebutuhannya berubah: Telegram bukan lagi adaptor terkunci, dan pemindaian "tanpa jaringan" kini mengecualikan `telegram.ts` saja.

## Membuat bot Telegram khusus alarm

Token dan chat ID jangan ditempel ke chat mana pun (termasuk ke Claude), Git atau tiket.

1. Di Telegram, buka `@BotFather`, kirim `/newbot`, beri nama khusus alarm. Jangan memakai bot lain.
2. Di server, buka berkas env dengan editor (`nano env.staging` atau berkas env produksi) dan isi `TELEGRAM_BOT_TOKEN=` dengan token dari BotFather. Izin berkas `chmod 600`.
3. Di HP, buka bot baru itu, tekan Start, kirim satu pesan.
4. Ambil chat ID di server (token tidak muncul di riwayat shell atau daftar proses). Ganti `env.staging` bila nama berkas lain:

   ```sh
   TOKEN=$(grep '^TELEGRAM_BOT_TOKEN=' env.staging | cut -d= -f2-)
   printf 'url = "https://api.telegram.org/bot%s/getUpdates"\n' "$TOKEN" | curl -s -K - | grep -o '"chat":{"id":-\?[0-9]*' | head -1
   unset TOKEN
   ```

   Angka di ujung baris adalah chat ID. Isi `TELEGRAM_CHAT_ID=` di berkas env yang sama.
5. Isi `ALERTS_ENABLED=true` dan `CONNECTORS_ENABLED=true` (hanya `APP_MODE=live`), lalu mulai ulang web dan worker. `CONNECTORS_ENABLED` juga membuka konektor lain: nyalakan sesuai daftar aktivasi, bukan hanya demi alarm.
6. Pengaturan > Alarm > Atur kanal: pilih Telegram, Simpan, lalu "Kirim uji".

## Belum dikerjakan atau belum diuji

- Tidak ada panggilan ke Telegram nyata.
- `deploy/docker-compose.staging.yml`: worker hanya di jaringan `backend` (`internal: true`), jadi alarm dari worker tidak bisa keluar. Perlu `networks: [backend, egress]` pada worker utama. `deploy/**` di luar batas tugas ini.
- `tests/unit/aktivasi.test.ts` gagal satu tes sejak `9b5ef2c`: tabel "Jawaban MZ" di `KEPUTUSAN-B1-B5.md` mengulang ID butir yang dibaca tes. Sudah gagal di basis, tidak diubah.
