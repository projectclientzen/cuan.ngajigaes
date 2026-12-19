# Latihan Fase 1: staging dalam kontainer, tanpa VPS

Tanggal: 19 Des 2026. Agen L. Seluruh latihan di satu mesin (4 vCPU, 16 GB RAM, Docker 29.9.3, Compose 5.7.1, PostgreSQL 16.16 Alpine). Mode `APP_MODE=test`, data sintetis, semua konektor, kirim WhatsApp dan alarm luar mati. Tidak ada VPS, domain, akun atau token asli.

Paket yang dilatih: [`deploy/`](../../../deploy/README.md). Skrip latihan: `deploy/latihan/`. Log di folder ini berupa teks tanpa rahasia (nilai cookie sesi disamarkan; kunci age latihan sekali pakai, tidak disimpan di repositori).

## Pengganti dan batas yang harus dibaca dulu

| Di latihan | Di VPS nyata | Akibat |
|---|---|---|
| TLS self-signed untuk `staging.contoh.test` | Let's Encrypt atau Caddy ACME | Penerbitan dan pembaruan sertifikat **belum teruji** |
| `rclone serve s3` dalam kontainer sebagai "luar VPS" (MinIO tidak bisa ditarik: image Docker Hub tidak ada dan quay.io diblokir sandbox) | Bucket S3 penyedia nyata | Tidak ada bandwidth, latensi, izin kunci akses atau retensi sisi penyedia yang teruji |
| Satu mesin, jaringan Docker lokal | VPS dengan firewall dan IP publik | Pemeriksaan "port tertutup" dilakukan dari host dan dari kontainer di jaringan lain, bukan dari internet |
| Image dibangun lewat proksi sandbox, tanpa apt | Build biasa | Hanya memengaruhi cara build, bukan isi |
| Unit systemd | Tidak dijalankan | Hanya `systemd-analyze verify` |

## L2. Proksi (nginx dan Caddy): `l2-nginx.log`, `l2-port-nginx.log`, `l2-caddy.log`, `l2-kontrol-buffer.log`

| Uji | Hasil nginx | Hasil Caddy |
|---|---|---|
| (a) SSE `event: hello` seketika | 0,019 dan 0,024 dtk | 0,021 dtk |
| (a) heartbeat tiap ~15 dtk, tidak berkelompok | 15,031 / 30,034 / 45,042 dtk | 15,030 / 30,032 dtk |
| (a) kontrol negatif: proksi sengaja salah (gzip + buffering untuk `text/event-stream`) | nol baris dalam 30 dtk, jadi uji ini memang mendeteksi proksi rusak | |
| (b) 26 login gagal dengan `X-Forwarded-For` palsu berbeda tiap permintaan, lewat proksi | 401 untuk ke-1 sampai ke-20, 429 mulai ke-21 | sama |
| (b) kontrol: langsung ke aplikasi tanpa proksi | semua 26 tetap 401, tidak pernah 429 | sama |
| (c) `Set-Cookie` sesi | `Secure; HttpOnly; SameSite=lax` | sama |
| (c) HSTS | ada di `/masuk`, SSE dan 404 | ada di semua |
| (c) http ke https | 301 | 308 |
| (c) Host atau SNI tak dikenal | ditolak (handshake gagal) | tidak diuji terpisah |
| (c) port | hanya proksi menerbitkan 80/443. Dari host: 3100 dan 5432 ditolak. Dari kontainer di jaringan lain: nama `db` dan `app` tidak ter-resolve, IP-nya timeout. Jaringan `backend` `internal: true`, worker tidak punya jalur keluar (`EAI_AGAIN`) | sama |

Temuan penting:

1. **Pembatasan laju login bisa dilewati bila proksi tidak menimpa XFF.** Aplikasi memercayai entri terakhir `X-Forwarded-For`. Tanpa penimpaan, klien mengirim XFF berbeda tiap percobaan dan tidak pernah kena batas 20 kegagalan per IP (kontrol langsung: 26 kali 401, nol 429). Dengan proksi yang menimpa, batas bekerja.
2. **Snippet nginx di OPERASI bagian 3 versi lama salah untuk lokasi SSE.** `add_header` dan `proxy_set_header` di tingkat `server` tidak diwarisi bila `location` mendefinisikan sendiri. Di `location = /api/v1/events` (yang punya `add_header X-Accel-Buffering`) HSTS hilang, dan bila `proxy_set_header Connection ""` dipakai, `Host` dan `X-Forwarded-For` ikut hilang. Versi di `deploy/nginx/` memindahkan header proksi ke `proxy-headers.conf` yang di-include di setiap location dan mengulang HSTS di lokasi SSE. Terbukti lewat log (HSTS ada di SSE, XFF tertimpa).
3. Kontrol negatif: `proxy_buffering on` saja tidak menunda event kecil. Penundaan baru terlihat bila ada gzip pada `text/event-stream` plus buffering. Konfigurasi kontrol ada di `deploy/latihan/nginx-buffer-sengaja.conf`.
4. Di `l2-nginx.log` (putaran pertama) daftar port host dari `/proc/net/tcp` kosong karena masalah mawk di skrip; diperbaiki dan hasilnya ada di `l2-port-nginx.log`. Daftar port host di `l2-caddy.log` juga memuat port 2024, 35369 dan 45743 milik sandbox, bukan milik stack.

## L3. Backup ke "luar VPS" dan restore: `l3-jadwal-backup.log`, `l3-restore.log`, `l3-percobaan1-restore-gagal-izin-kunci.log`

Jadwal: penjadwal di kontainer `backup` dengan interval latihan 90 dtk (produksi: harian 19:00 UTC = 02:00 WIB).

- Putaran 1 dan 2 gagal `NoSuchBucket` 404. Penyebabnya artefak server tiruan (folder bucket dibuat dari luar tidak terlihat oleh `rclone serve s3` sampai putaran 3), bukan galat produk. Berkas tetap di `/backup/pending`, lalu terkirim semua pada putaran 3 (mekanisme catch-up bekerja).
- Putaran 3: unggah, unduh ulang, cocokkan sha256, baru pindah ke `/backup` (folder yang dipantau alarm umur backup), retensi menghapus kelebihan di hari yang sama.
- Berkas backup berawalan `age-encryption.org/v1`, nol kemunculan `PGDMP`. `AGE-SECRET-KEY` tidak ditemukan di env, volume backup, maupun kontainer backup, app, worker dan db.
- `ops:check`: OK pada batas 26 jam, ALARM pada batas 0,005 jam.
- Tujuan dimatikan: putaran gagal, berkas tertahan di `pending`, jumlah terverifikasi di `/backup` tidak bertambah. Setelah tujuan hidup lagi, putaran berikutnya mengirim dan memverifikasi yang tertahan.
- Restore dari tujuan ke database kosong: DB fixture (1 identitas opt-out, 1 tujuan diblokir, 4 pesan, 1035 order dan pembayaran) pulih dalam 3 dtk, `VERIFIKASI LULUS` untuk pembayaran (store-demo 955 order, Rp93.695.000; store-b 35 order, Rp3.138.000), opt-out dan pesan terkirim; pengiriman tertutup otomatis; jumlah baris sama dengan sumber. Backup terjadwal `ngajigaes_staging` juga pulih (3 dtk).
- Kunci salah: keluar kode 1 ("no identity matched any of the recipients"). Berkas tujuan rusak 1 byte: `sha256sum FAILED`, database tujuan tidak dibuat.
- **Percobaan pertama gagal** (`l3-percobaan1-restore-gagal-izin-kunci.log`): `age` di kontainer non-root (uid 1000) tidak bisa membaca kunci mode 0600 milik root, dan skrip uji saat itu salah melaporkan lulus pada uji kunci salah (kode keluar tidak dibaca lewat `PIPESTATUS`). Skrip uji diperbaiki, dan README menginstruksikan kunci sementara mode 0400 milik uid 1000, dipasang read-only lalu dihapus. Log yang dipakai sebagai bukti lulus adalah `l3-restore.log`.
- Waktu pada DB kecil tidak mewakili RTO. RTO yang lebih berarti ada di L4.

## L4. Beban dalam kontainer: `l4-beban.log`, `ringkasan-100k-kontainer.json`

100.040 order (100.000 toko uji, 61.392 kredit), 10 pengguna, melalui proksi TLS ke app dalam kontainer, PostgreSQL dalam kontainer pada mesin yang sama, `shared_buffers` 128 MB, tanpa batas CPU/RAM kontainer. Seed 17,5 dtk. Catatan: bidang `lingkungan` di JSON berasal dari `perf-run.ts` yang menulis "PostgreSQL lokal satu mesin dengan aplikasi, next start"; yang sebenarnya dijalankan adalah kontainer seperti di atas.

| Skenario | Pengguna | Permintaan | p50 | p95 | p99 | Galat |
|---|---|---|---|---|---|---|
| Ringkasan (dasar) | 1 | 30 | 435 ms | 486 ms | 487 ms | 0 |
| Ringkasan | 10 | 300 | 1931 ms | 2276 ms | 2700 ms | 0 |
| Campuran | 10 | 300 | 1330 ms | 1856 ms | 2044 ms | 0 |

Sasaran p95 ≤ 3000 ms: lulus, nol galat. Margin tidak besar untuk ringkasan 10 pengguna (2276 dari 3000 ms).

Sumber daya (maksimum dari pengambilan contoh ~1-2 dtk, 37 sampel, 100% = satu vCPU): app CPU maks 95,5% (rata-rata 31,9%), RAM maks 425 MiB; **db CPU maks 380% (rata-rata 319%, hampir seluruh 4 vCPU), RAM maks 714 MiB**; proksi 1,1% dan 6,9 MiB; tiga worker masing-masing sekitar 90 MiB dan CPU di bawah 3%. Penghambat utamanya database, bukan Node.

RTO 100.000 order: backup, enkripsi, unggah dan verifikasi tujuan 4 dtk (24 MB terenkripsi); unduh 0 dtk; restore dan verifikasi 5 dtk; total pemulihan 5 dtk, `VERIFIKASI LULUS` (store-demo 85.110 order terbayar, Rp7.667.625.000). Unduh 0 dtk karena tujuan ada di mesin yang sama: **di VPS nyata, waktu unduh dari penyedia dan bandwidth harus diukur ulang**.

Ini bukan janji kapasitas VPS. Mesin latihan 4 vCPU/16 GB bukan spesifikasi VPS, dan CPU database yang hampir penuh pada 10 pengguna menunjukkan VPS dengan 2 vCPU kemungkinan lebih lambat (belum diuji).

## Gerbang kualitas setelah perubahan

Satu-satunya perubahan di `app/`: `next.config.ts` menambah `output: "standalone"` hanya bila `NG_STANDALONE=1`. Build, `next start` dan e2e tidak berubah. Hasil 19 Des 2026 dengan perubahan itu:

| Gerbang | Hasil |
|---|---|
| lint | bersih |
| typecheck | bersih |
| `npm test` | 643 lulus (44 berkas) |
| `npm run test:integration` | 306 lulus, 1 dilewati (307 total, sama seperti dasar) |
| `npm run build` | berhasil |
| e2e demo (Chromium `/opt/pw-browsers/chromium`, config sementara tidak di-commit) | 152 lulus, 7 dilewati (sama seperti dasar) |
| e2e P4 | 10 lulus |

`bukti/` dikembalikan dengan `git checkout -- bukti/`; config Playwright sementara dihapus.

## Yang belum teruji (wajib diulang di VPS nyata)

Sertifikat Let's Encrypt atau ACME Caddy dan pembaruannya; penyimpanan penyedia nyata (izin kunci akses, latensi, bandwidth, RTO unduhan); firewall UFW dan perilaku iptables Docker di host nyata; port tertutup diperiksa dari internet; unit systemd; kapasitas VPS (CPU, RAM, disk) dan p95 di sana; batas CPU/RAM per kontainer; pembaruan image dan rollback pada VPS.
