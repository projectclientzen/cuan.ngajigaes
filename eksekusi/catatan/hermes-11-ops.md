# Hermes 11 · Rilis satu perintah, batas egress, staging mati

Untuk Hermes di VPS. Hemat token: jalankan perintah, salin keluaran ringkas, jangan analisis panjang. Jangan menulis host, IP, email, ID, token atau angka omzet ke repo.

Izin tertulis pemilik ada di teks kiriman. Konektor Scalev dan Meta tetap menyala. WooWa tetap mati. Jangan ubah `CLAUDE.md`.

## T0 · Daftar situs tetangga (sekali)
Tulis 5 host yang selama ini dipakai `cek5` (satu per baris, tanpa `https://`) ke `/etc/ngajigaes/cek5.list`, lalu `chmod 600`.

## T1 · Rilis ke hash di teks kiriman
```sh
cd /srv/ngajigaes-produksi && git fetch && git show <hash>:deploy/scripts/rilis-produksi.sh | NG_REPO=$PWD bash -s -- <hash>
```
Bukti: blok `RINGKASAN` saja. Bila `MUNDUR` atau `BERHENTI`: berhenti, lapor, jangan lanjut T2.

## T2 · Batas egress R-59 (README-produksi 8c)
1. Syarat: `docker compose version` minimal 2.24 dan `docker run --rm ngajigaes-worker:produksi node -v` minimal 22.21. Tidak memenuhi: lewati T2, tulis versinya.
2. Backup manual dulu. Lalu pasang sesuai 8c (`$EG down && $EG up -d`, **tanpa `-v`**). Aplikasi mati sekitar 1 menit.
3. Bukti: tiga baris periksa 8c (lulus = `<kode HTTP> GAGAL GAGAL`), `/masuk` 200, `cek5` sebelum dan sesudah.
4. Gagal: cabut sesuai 8c, lapor.

## T3 · Matikan staging
Uji beban T3 sudah lulus. Di checkout staging: `docker compose ... stop` (bukan `down -v`, volume tetap). Bukti: port 3120 tidak menjawab, `cek5` tetap sama.

## T4 · Hapus kunci age dari server
Hanya bila pemilik sudah mengirim 6 karakter terakhir kunci dan cocok dengan `/dev/shm/ng-kunci`: `shred -u` berkas kunci di `/dev/shm`. Belum dikirim atau tidak cocok: lewati dan tulis "menunggu pemilik".

## T5 · Penutup
```sh
cd /srv/ngajigaes-produksi && bash deploy/scripts/cek-produksi.sh
$PSQL -Atc "select count(*), count(*) filter (where signature_valid), max(received_at) from event_inbox where source = 'scalev' and received_at > now() - interval '2 days'"
```
Baris kedua membuktikan webhook asli dari Scalev sudah masuk (bukan angka bisnis).

Lapor ke branch `hermes/ops-11`, jangan merge. Laporan maksimal 30 baris: RINGKASAN T1, hasil T2, T3, T4, keluaran `cek-produksi.sh` dan baris event webhook.
