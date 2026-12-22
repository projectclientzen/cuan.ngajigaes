# Agen V · tinjauan keamanan ketiga (22 Des 2026)

Cabang `agen/keamanan-3` dari `agen/after-sales` (`a1a1e2a`). Tinjauan kode, tes lokal dan skill `security-review` (dijalankan sendiri tanpa subagent). Bukan uji penetrasi: tidak ada pemindaian host, jaringan keluar (selain registri paket), token atau deploy. Ringkasan temuan R-14 sampai R-20 dan gerbang konektor ada di [KEAMANAN.md](../KEAMANAN.md) bagian 3b dan 6.

## Hasil

Tidak ada temuan Tinggi atau Sedang (keyakinan sedang: dasar tinjauan kode manual dan tes, belum ada uji pihak luar). Tujuh temuan Rendah diperbaiki (R-14 sampai R-20; R-20 menyusul: `contact_replies` ikut retensi riwayat pesan, integrasi 388, unit 750, build lulus, e2e tidak diulang).

## Diperiksa dan dinilai cukup

| Area | Yang dilihat |
|---|---|
| Rute Peta Produk | Izin `maps.*` per rute; tema dikunci menurut `store_id`; produk anak tangga divalidasi milik toko; akun terbatas produk dan PIC kehilangan `maps.*`; `viewer` hanya agregat; aktivasi dan arsip butuh MFA segar. |
| Impor tag CSV | Batas 200 KB (karakter) dan 5.000 baris; pola tag ketat; disaring menurut toko dan PIC; kontak di luar cakupan dijawab "tidak ditemukan"; tag tidak diekspor; `csvCell` menetralkan `= + - @`, tab dan CR pada ekspor. |
| Mesin after-sales dan antrean tawaran | Isolasi toko; kunci per kontak; batas frekuensi ditegakkan terpusat di `domain/woowa/dispatch` (penundaan hanya menahan); STOP menutup kartu dan tawaran; pesan yang dicabut/diblokir dibatalkan; transport tetap mode simulasi dengan kirim mati. |
| Simulasi balasan WA | Hanya pemilik (`demo.control`), 404 di live, kontak diperiksa milik toko. |
| SSE | Hanya jenis dan revisi, disaring izin; tertutup saat akses dicabut atau cakupan berubah. Perubahan daftar produk tidak dibandingkan (tidak ada data yang ikut terkirim). |
| Sesi | Rotasi saat login, pencabutan saat keluar, pengguna nonaktif langsung putus, `__Host-` + Secure + HttpOnly + Lax di live, login dibatasi laju. |
| Webhook Scalev | HMAC `timingSafeEqual` atas isi mentah, batas 256 KB, dedup, karantina 500/jam, `business.test_event` tanpa tanda tangan dibalas 200 tanpa disimpan, replay sesudah retensi ditahan pemeriksaan usia event order. |
| Cache, ekspor, rahasia | Kunci cache per toko dengan sidik cakupan; kekuatan rahasia live diperiksa; `secret_ref` tidak dicatat. |
| Dependensi | `npm audit --omit=dev`: 0 kerentanan. |

## Sisa dari Agen T (hitungan peserta se-toko)

Diputuskan diperbaiki (R-16): perubahan kecil di `server/crm/pipelines.ts`.

## Catatan yang bukan temuan

- Mengarsipkan tema membatalkan antrean, tetapi tawaran yang sudah dibuat dan pesan yang sudah antre tetap ada. Ini perilaku bisnis; pemilik perlu tahu.
- Balasan masuk nyata: `recordReply` tidak menyimpan isi pesan, jadi penanganan kata STOP harus ada di lapisan webhook. Dua balasan yang datang bersamaan bisa membuat dua tugas balas.
- Tidak ada pembatas laju untuk impor dan API terautentikasi (R-06), tidak diubah.
- R-13 tetap menunggu keputusan pemilik.

## Belum diperiksa

- E2E pada `agen/woowa-adaptor`.
- Infrastruktur VPS dan proksi, perilaku Scalev/Meta/WooWa nyata, rantai pasok di luar `npm audit`.

## Hasil uji

| Perintah | Hasil |
|---|---|
| lint, typecheck | bersih |
| `npm test` | 750 lulus |
| `test:integration` (basis data baru) | 387 lulus |
| build | lulus |
| e2e demo | 167 lulus, 7 dilewati |
| e2e P4 | 10 lulus |
| `npm audit --omit=dev` | 0 kerentanan |

E2E memakai konfigurasi Playwright sementara (Chromium `/opt/pw-browsers/chromium`, tanpa trace), tidak di-commit.

## Tinjauan `agen/woowa-adaptor` (`c5ec18a`)

Temuan R-21 (Sedang) sampai R-26 (Rendah) dan yang dinilai cukup: [KEAMANAN.md](../KEAMANAN.md) bagian 3c. Cara: baca diff, jalankan `woowa-notifapi.test.ts` cabang itu (17 lulus) dan dua kiriman webhook sementara di worktree terpisah untuk R-21. Tidak ada berkas Agen W yang diubah.

Saat cabang itu digabung, tes "R-10: rute di luar /api/v1" di `otorisasi-rute.test.ts` akan gagal sampai rute `webhooks/woowa/[token]` ditambahkan ke daftarnya.

## Tinjauan ulang `9b9b117`

R-21, R-25, R-26 diperbaiki. Baru: R-27 (Sedang, STOP hilang bila field pengirim pertama bukan nomor) dan R-28 (Rendah, pemutus). R-24 bisa diterima selama satu toko aktif. Rincian di `KEAMANAN.md` bagian 3c. Uji di cabang itu: typecheck, lint, unit 766, integrasi 410, build lulus.

## R-22: log proksi

Izin orchestrator untuk templat nginx di `deploy/nginx/`. `access_log off` saja tidak cukup: penolakan `limit_req`, upstream mati dan isi besar mencatat baris permintaan di error log, jadi ditambah `error_log /var/log/nginx/error.log crit` pada lokasi itu (galat upstream untuk jalur ini tidak lagi tercatat di nginx; aplikasi dan jalur lain tidak berubah). Uji: `nginx -t` dan permintaan nyata terhadap `nginx:stable` dengan upstream tiruan, untuk kedua templat: 0 baris bertoken, satu header HSTS, `X-Forwarded-For` tetap ditimpa, webhook Scalev tetap tercatat. Caddy (`caddy:2`, tidak diubah): 1 baris bertoken saat upstream mati.

Susulan (izin orchestrator): `deploy/caddy/Caddyfile` menyaring `request>uri` di log bawaan. Uji `caddy:2` (validate, teruskan utuh, isi besar, upstream putus/mati, respons terpotong, huruf besar, query): 5 baris bertoken menjadi 0, URI rute lain tetap utuh. `Caddyfile.berkas` disamakan sesudahnya (izin tambahan): kini bedanya dengan `Caddyfile` hanya komentar judul dan baris `tls`; batas isi dan log diuji dengan `caddy:2`, hasil sama.

## Batas ukuran isi proksi (temuan Agen Y)

Dua rute CSV iklan diberi 2m di kedua templat nginx dan `Caddyfile`; rute lain tetap 512k. Uji `nginx:stable` dan `caddy:2`: 1,5 MB ke rute impor diteruskan utuh, 2,5 MB ditolak 413, 600 KB ke rute lain (termasuk approve/review dan webhook) ditolak 413, impor tag 450 KB lolos; token WooWa tetap 0 baris di log.

## Tinjauan ulang WooWa `f38072a`

R-27, R-28 dan R-24 diperbaiki; tidak ada temuan Tinggi/Sedang baru yang menahan penggabungan. Sebelum kirim nyata ada dua syarat di gerbang (`KEAMANAN.md` bagian 6): `unknown` tidak bisa diselesaikan, dan respons kunci salah belum diketahui. Cek di worktree: lint, typecheck, unit 795, integrasi 429, build lulus; e2e tidak dijalankan.


## Tinjauan WooWa siap kirim `f7ddcf0`

Temuan R-29 (Sedang), R-30, R-31 (Rendah) di `KEAMANAN.md` bagian 3d, dikirim ke Agen AA. Berkas AA tidak diubah.

Cek ulang `c0b236b`: R-29 dan R-30 diperbaiki, R-31 diaudit. Siap digabung.

Susulan `6f2a4e6`: nomor kontak ditolak sebagai nomor uji. Siap digabung.

## Lintasan akhir atas `067f08e` (semua saklar menyala)

R-32 diperbaiki (`product-map/plan.ts`, `crm/product-map.ts`, tes di `peta-produk.test.ts`; gagal tanpa perbaikan). R-33 sampai R-36 dicatat di `KEAMANAN.md` bagian 3e dan 6. E2E tidak dijalankan.

## `agen/kontak-id-stabil` (dari `800bd64`)

R-37 (kontak) dan R-38 (produk): pembatasan cakupan memakai UUID, bukan indeks urut. Tes balapan di `app/tests/integration/kontak-id-stabil.test.ts`; keduanya gagal tanpa perbaikan. Tanpa migrasi. Rute `/contacts`, SSE dan ekspor tidak perlu diubah: rute CRM sudah memakai UUID dengan saringan `owner_id`, SSE tidak membawa ID, ekspor memakai `scopeDataset`.
