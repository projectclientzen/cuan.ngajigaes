# Agen Y: batas laju API (R-06)

22 Desember 2026 · cabang `agen/rate-limit` · tanpa migrasi, tanpa jaringan luar atau deploy.

## Cara kerja

- Kode: `app/src/server/rate-limit.ts`, dipanggil dari `requireSession(req)` (`server/auth.ts`). Rute baru yang memakai `requirePermission(perm, req)` atau `crmRoute` otomatis ikut. Rute yang lupa mengirim `req` tidak dibatasi.
- Hitungan memakai inti yang sama dengan pembatas login (`countHit` di `auth-ratelimit.ts`, tabel `auth_attempts`, bucket `rl:…`). Ada di PostgreSQL, jadi berlaku lintas proses. Satu tulis tambahan per mutasi, ekspor, impor atau pencarian.
- Jendela tetap: di pergantian jendela bisa lolos sampai 2x batas.

| Kelas | Batas | Kunci | Yang masuk |
|---|---|---|---|
| mutation | 60 / menit | pengguna + toko | POST/PUT/PATCH/DELETE `/api/v1/*` selain di bawah |
| import | 10 / jam | pengguna + toko | `ads/imports`, `ads/imports/[id]/approve`, `contacts/tags/import` (pratinjau tag ikut terhitung) |
| export | 20 / jam | pengguna + toko | `exports`, `products/export`, `experiments/export` |
| search | 120 / menit | pengguna + toko | GET dengan `?q=` |
| anon | 60 / menit | HMAC IP | permintaan tanpa sesi sah ke rute terlindung |
| SSE | 3 serentak | pengguna | `GET /events`; per proses (N proses = sampai 3N) |

Angka usulan; ubah di `RATE_CLASSES` / `SSE_PER_USER`.

## Dikecualikan (sengaja)

- `session`, `auth/*`: login dan MFA punya pembatas sendiri; pencabutan sesi tidak boleh tertahan.
- `woowa/emergency-stop`, jeda dan batal broadcast atau alur: rem tidak boleh tertahan kuota.
- Webhook: tidak lewat `requireSession`, jadi tidak pernah 429 dari sini (R-26).
- Mode demo: tanpa basis data, tidak dibatasi.

## Perilaku yang berubah

- SSE: tab ke-4 ditolak 429. Tab itu menampilkan status terputus dan tetap memuat ulang data lewat polling 30 detik. Pesan 429 tidak bisa dibaca `EventSource`. Sebelumnya batas 8 dengan mengusir yang tertua; dengan batas 3 cara itu membuat tab saling mengusir tiap 3 detik.
- Pesan 429 lain tampil lewat komponen galat dan toast yang sudah ada. Tidak ada perubahan komponen UI, jadi tidak ada e2e baru.
- Permintaan tanpa alamat klien (tanpa `X-Forwarded-For`/`X-Real-IP`) tidak masuk kelas anon. Di belakang proksi `deploy/` alamat selalu ada.

## Uji lokal

- `NG_RATE_FACTOR` (≥ 1) mengalikan semua batas di demo/test; diabaikan di live. Dipakai `otorisasi-rute.test.ts`, yang menyapu semua rute x semua peran dalam kurang dari satu menit. Uji beban tulis lewat HTTP juga perlu variabel ini.
- Batas nyata diuji di `tests/integration/rate-limit.test.ts`; klasifikasi rute di `tests/unit/rate-limit.test.ts`.

## Untuk ditindaklanjuti (di luar berkas saya)

- `deploy/nginx/staging.conf.template` memasang `client_max_body_size 512k`, sedangkan impor CSV iklan menerima sampai 1.000.000 karakter. Berkas impor besar akan ditolak proksi.
- Baris `auth_attempts` tidak pernah dibersihkan (sama seperti bucket login). Jumlahnya sebatas pengguna x toko x kelas, ditambah satu per IP anonim.
