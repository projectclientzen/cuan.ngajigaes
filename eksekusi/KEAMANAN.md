# Tinjauan keamanan pra-staging NgajiGaes

19 Desember 2026 · Agen M · cabang `agen/pengerasan-fase0` · lingkup: kode di `app/` dan migrasi basis data. Tidak ada deploy, akun asli atau panggilan jaringan keluar selain registri paket (`npm audit`).

**Batas tinjauan.** Ini tinjauan kode dan konfigurasi oleh agen, bukan uji penetrasi. Yang diperiksa: header, cookie, CSRF, pembatasan laju, rahasia mode live, dependensi, pelindung append-only. Yang tidak diperiksa: infrastruktur VPS dan proksi (belum ada), seluruh jalur SQL dinamis satu per satu, perilaku Scalev/Meta/WooWa nyata, kerentanan rantai pasok di luar `npm audit`. Hasil bukan pernyataan aplikasi aman.

## 1. Temuan dan perbaikan

Tingkat: Tinggi (bisa merusak bukti atau data tanpa izin), Sedang (butuh syarat tambahan atau dampak terbatas), Rendah.

| ID | Temuan | Tingkat | Perbaikan | Tes |
|---|---|---|---|---|
| K-01 | Migrasi 0921 mengizinkan `DELETE` pada `audit_log`, `message_events`, `message_attempts` bila `ng.retention_purge = 'on'`. Bendera `set_config` bisa dinyalakan sesi mana pun, termasuk lewat celah SQL di aplikasi. 0922 punya celah sejenis untuk `stage_history.reason` (`ng.privacy_scrub`). | Tinggi | Migrasi 0960: bendera tidak lagi dibaca. Pelindung memeriksa peran yang berlaku (`current_user = 'ng_purge_owner'`). Penghapusan hanya lewat tiga fungsi SECURITY DEFINER milik peran itu (`ng_purge_audit_log`, `ng_purge_messages`, `ng_scrub_stage_history_reason`), `search_path` dikunci, EXECUTE dicabut dari PUBLIC dan hanya diberi ke `ng_purge_runner`. Kode `retention.ts` dan `erase.ts` memanggil fungsi, bukan `set_config`. | `retensi-pelindung.test.ts` (8), `retensi-pg.test.ts` |
| K-02 | `message_blocks` (bukti STOP/opt-out, "tidak dihapus" menurut 0700) tidak punya pelindung di basis data, hanya kebiasaan aplikasi. Sesi mana pun bisa menghapus blokir dan membuat nomor opt-out bisa dikirimi pesan lagi. | Tinggi | Trigger `message_blocks_append_only` (UPDATE/DELETE per baris ditolak). Aplikasi hanya `INSERT ... ON CONFLICT DO NOTHING` dan `SELECT`, jadi tidak ada alur yang terganggu. | `retensi-pelindung.test.ts` (baris nyata, jumlah tidak berubah) |
| K-03 | Tidak ada header keamanan: tanpa CSP, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, `nosniff`. Halaman bisa dibingkai situs lain (clickjacking). | Sedang | `src/server/security-headers.ts`. Header dasar lewat `next.config.ts`. CSP bernonce per permintaan lewat `src/proxy.ts` (`script-src 'self' 'nonce-…' 'strict-dynamic'`, `frame-ancestors 'none'`, `object-src 'none'`, `base-uri`/`form-action` `'self'`, font dan gambar same-origin). CSP penutup (`default-src 'none'`) untuk API. HSTS hanya di mode live. Layout root `force-dynamic` agar halaman 404 juga bernonce. | `keamanan.test.ts`, e2e `seguranca.spec.ts` (header, nonce cocok dengan HTML, 11 halaman tanpa pelanggaran CSP di Chromium, bingkai situs asing ditolak) |
| K-04 | Pemeriksaan Origin (CSRF) hanya ada di 13 rute dan di semua rute CRM lewat `checkMutation`. Rute mutasi lain (mis. `/decisions`, `/targets`, `/exports`, `/finance/*`, `/experiments/*`, `/ads/*`) hanya bergantung pada `SameSite=Lax`. | Sedang | Penjaga tunggal di `proxy.ts` untuk semua `POST/PUT/PATCH/DELETE` di `/api/`: `Origin` harus sama dengan `Host` (atau `X-Forwarded-Host` pertama); tanpa `Origin`, `Sec-Fetch-Site: cross-site/same-site` ditolak. Webhook (`/api/webhooks/`, server ke server, bertanda tangan) dikecualikan. Gagal tertutup: 403 `BAD_ORIGIN`. | `keamanan.test.ts` (tabel kasus), e2e (4 rute berbeda, termasuk tanpa sesi) |
| K-05 | Cookie sesi `Secure` hanya bila `NODE_ENV=production`. Live yang dijalankan dengan `NODE_ENV` lain mengirim cookie lewat http. | Sedang | `sessionOptions()`: live selalu `Secure`, `HttpOnly`, `SameSite=Lax`, `Path=/`, tanpa `Domain`, nama `__Host-ng_session` (browser menolak cookie itu bila tidak Secure atau punya Domain). TTL 12 jam dan validasi sesi di DB sudah ada. | `keamanan.test.ts` |
| K-06 | Live hanya memeriksa panjang `SESSION_SECRET` (≥ 32). `xxxxxxxx…` atau "ganti-dengan-rahasia…" lolos. Sama untuk kunci MFA (32 byte sama) dan `IDENTITY_KEY`. | Sedang | `weakSecretReason()` di mode live: karakter berbeda < 10, pola berulang, kata contoh/placeholder ditolak saat startup. Kunci MFA: < 12 nilai byte berbeda ditolak. `IDENTITY_KEY` live diperiksa sama saat dipakai. Demo dan test tetap boleh (data sintetis). | `keamanan.test.ts`, `env.test.ts`, `live-mati-pg.test.ts` |
| K-07 | Akun seed (`*@ngajigaes.test`, sandi acak tetapi tersimpan di `.pgdata/seed-credentials.json` lokal) bisa login di live bila barisnya ada di tabel `users`, mis. dump DB uji yang terbawa ke live. | Rendah | Login live menolak domain cadangan RFC 2606 (`.test`, `.example`, `.invalid`, `.localhost`) dengan hasil yang sama persis dengan sandi salah, tercatat di audit, tanpa sesi. Skrip seed sudah menolak `APP_MODE=live`. | `auth-sesi.test.ts` |
| K-08 | Zod 4 di browser mencoba `new Function("")` (jalur cepat); aman, tetapi tercatat sebagai pelanggaran CSP di Pengaturan. | Rendah | `zod-tanpa-jit.ts` dimuat pertama oleh dua komponen klien (`z.config({ jitless: true })`). Server tetap JIT. | e2e (nol pelanggaran `securitypolicyviolation`) |
| K-09 | Dependensi produksi. | Info | `npm audit --omit=dev` dan `npm audit`: 0 kerentanan. Tidak ada yang perlu diperbaiki. Patch `next` 16.5.3 tersedia; tidak dinaikkan karena tidak ada advisori dan kenaikan versi butuh retest penuh di luar lingkup ini. | – |

## 2. Yang sudah baik (diperiksa, tidak diubah)

- **Login dan MFA**: pembatas laju bertahap per akun (5 gagal, kunci 30 dtk menggandakan sampai 15 menit) dan per IP (20), login tak dikenal ikut dibatasi, kode MFA punya bucket sendiri; hash sandi scrypt, perbandingan waktu-konstan, hash tiruan agar waktu respons tidak membocorkan akun, id sesi dirotasi tiap login. Teruji di `auth-sesi.test.ts`.
- **Reset sandi**: tidak ada alur reset sandi atau "lupa sandi" di aplikasi (tidak ada rute), jadi tidak ada permukaan yang perlu dibatasi. Reset MFA (`resetMfa`) tidak punya rute publik; satu-satunya jalan adalah `ops:mfa-reset` dari shell server (bagian 3g). Bila alur reset dibuat kelak, wajib memakai `recordFailure`/`retryAfterSec` yang sama dan jawaban generik.
- **Webhook Scalev**: HMAC atas isi mentah, `timingSafeEqual`, batas isi 256 KB, event tak bertanda tangan masuk karantina, dedup lewat inbox unik. Skema tanda tangan nyata tetap menunggu validasi (Fase 0).
- **Rute demo**: lima rute `/api/v1/demo/*` menjawab 404 di live; kontrol skenario butuh izin `demo.control`. Cookie demo (`userId`, `role`) tidak dipakai di mode non-demo: sesi test/live hanya dibaca dari `sid` di `auth_sessions`.
- **Rahasia**: token lewat `secret_ref`, tidak di Git. `.env` diabaikan Git.

## 3. Sisa risiko

| ID | Risiko | Tingkat | Catatan dan syarat staging |
|---|---|---|---|
| R-01 | Pelindung append-only tidak menahan **superuser PostgreSQL** atau anggota `ng_purge_owner` (mereka bisa `SET ROLE` atau mematikan trigger). | Tinggi bila dilanggar | **Diperbaiki di kode, paket staging dan paket produksi** (Agen AL, `agen/peran-db`, bagian 3k): web, worker, migrasi dan backup memakai peran non-superuser; superuser hanya dipakai layanan `roles` dan pemulihan. **Belum berlaku di server mana pun** sampai staging atau produksi dinaikkan dengan kode ini (produksi yang sudah berjalan: `deploy/README-produksi.md`, "Pasang peran DB"). Sisa: `ngajigaes_migrate` pemilik skema, jadi pemegang sandinya tetap bisa mematikan trigger; superuser tetap bisa segalanya. Pengembangan lokal (`db:up`) masih memakai superuser. |
| R-02 | Fungsi pembersih menerima `cutoff` apa saja. Peran dengan `ng_purge_runner` yang dikuasai penyerang bisa menghapus audit dan riwayat pesan yang sudah terminal, termasuk yang masih muda. Batas bawah masa simpan dijaga domain/API, bukan SQL, karena tes retensi memakai waktu simulasi di masa depan (batas `now()` di SQL membuat tes itu tidak mungkin). Fungsi tetap menjaga: entitas `privacy`/`retention` tidak pernah terhapus, pesan berisi STOP tidak terhapus, `consent_log` dan `message_blocks` tidak tersentuh. | Sedang | Sejak 1160 hanya `ngajigaes_worker` anggota `ng_purge_runner` (dan `ngajigaes_migrate` dengan ADMIN). Web tidak anggota: ia hanya mendapat EXECUTE pada dua fungsi penyamaran (`ng_scrub_stage_history_reason`, `ng_scrub_provider_ref`), dan retensi nyata yang diminta lewat API diantre ke worker (balasan 202, audit `retention.requested`). |
| R-03 | `style-src 'unsafe-inline'`: 30 komponen memakai atribut `style` (lebar bar, grafik). Injeksi CSS masih mungkin; injeksi skrip tidak (skrip bernonce, tanpa `unsafe-inline`/`unsafe-eval`). | Rendah | Pindahkan gaya dinamis ke variabel CSS atau kelas bila ingin menutupnya. |
| R-04 | CSRF memakai `Host`/`X-Forwarded-Host`. Proksi yang tidak meneruskan `Host` asli membuat **semua** mutasi browser ditolak 403 (gagal tertutup, bukan celah). | Operasional | Konfigurasi proksi harus meneruskan `Host` (`proxy_set_header Host $host`) atau `X-Forwarded-Host`. Uji di staging. |
| R-05 | Alamat klien untuk pembatas laju diambil dari entri terakhir `X-Forwarded-For`. Tanpa proksi tepercaya di depan, klien bisa memalsukannya dan menghindari bucket IP (bucket akun tetap berlaku). | Rendah | Server hanya mendengar di `127.0.0.1`; wajib di belakang proksi yang menimpa `X-Forwarded-For`. |
| R-06 | **Laju: diperbaiki** (Agen Y, 22 Des 2026). API terautentikasi dibatasi per pengguna dan toko: mutasi 60/menit, impor CSV dan aktivasinya 10/jam, ekspor 20/jam, pencarian (`?q=`) 120/menit, SSE 3 aliran per pengguna; tanpa sesi 60/menit per IP. 429 + `Retry-After`, tercatat di `audit_log` (`rate_limit.blocked`). **Sisa:** ukuran isi tetap dijaga proksi; baca tanpa `?q=` tidak dibatasi; batas SSE per proses; demo tidak dibatasi. Rincian: [catatan/agen-Y-rate-limit.md](catatan/agen-Y-rate-limit.md). Tes: `rate-limit.test.ts` (unit dan integrasi). | Rendah | Angka masih usulan, menunggu keputusan pemilik. |
| R-07 | HSTS `max-age` 1 tahun tanpa `includeSubDomains`/preload (disengaja agar subdomain lain tidak ikut terkunci). Aplikasi mengirimnya hanya di `APP_MODE=live`; proksi `deploy/` membuang kiriman itu dan memasang miliknya (bagian 4a). | Info | Pasang aplikasi selalu di belakang proksi `deploy/`; tanpa proksi itu, staging (`test`) tidak punya HSTS. |
| R-08 | Satu pengecekan `npm audit` pada satu waktu; tidak ada pemindaian berkala, SAST atau pindai rahasia otomatis di CI. | Sedang | Jadwalkan `npm audit --omit=dev` dan pindai rahasia di CI staging. |
| R-09 | Demo/test mengizinkan rahasia lemah dan akun seed `.test`. Hanya aman bila lingkungan itu tidak terbuka ke internet. | Rendah | Staging (`APP_MODE=test`) tetap di balik TLS dan, sebaiknya, daftar IP atau SSO proksi; jangan isi data pelanggan nyata. |
| R-10 | **Ditutup 22 Des 2026** (tinjauan kode kedua, bagian 3a). R-11 dan R-12 kemudian diperbaiki; R-13 terbuka. Uji penetrasi eksternal belum dilakukan. | Info | Uji penetrasi sebelum produksi tetap disarankan (Fase 2). |
| R-11 | **Diperbaiki** (Agen T, `a1a61cc`). Monitor alur tidak menyaring peserta menurut PIC: akun PIC melihat nama, `contact_id` dan tahap semua peserta. | Sedang | Peserta disaring menurut `owner_id`. Tes: `otorisasi-rute.test.ts`. |
| R-12 | **Diperbaiki** (Agen T, `a1a61cc`). `GET /crm/options`, `validate` dan `simulate` alur memberi akun terbatas produk daftar produk seluruh toko dan nama pengguna. | Rendah | Ketiga rute kini memeriksa cakupan kontak. Tes: `otorisasi-rute.test.ts`. |
| R-13 | Kebijakan retensi, jalankan retensi dan konfigurasi peringatan berlaku global, tetapi hanya butuh peran pemilik di toko sesi. | Rendah | Keputusan pemilik: wajibkan pemilik di semua toko sebelum ada pemilik kedua. |

## 3a. Tinjauan kode kedua: SQL dinamis dan otorisasi per rute (Agen U, 22 Des 2026)

Tabel inventaris lengkap: [catatan/agen-U-keamanan-2.md](catatan/agen-U-keamanan-2.md). Ini tinjauan kode dan tes lokal, bukan uji penetrasi.

- **Inventaris:** 75 berkas rute (73 di `/api/v1` dengan 91 pasangan metode+rute, 2 webhook). Tidak ada server action.
- **SQL dinamis:** 647 pemanggilan kueri disaring dengan pindaian AST dan dibaca manual. Tidak ada injeksi: nilai lewat parameter, kolom dari daftar tetap, `LIKE` di-escape, tidak ada `ORDER BY` atau identifier dari input permintaan.
- **Otorisasi:** `otorisasi-rute.test.ts` menguji tiap rute `/api/v1` tanpa sesi (401), dengan peran tanpa izin (403), dengan `?store_id` toko lain (403) dan dengan ID toko lain (404, data tidak berubah). Rute baru tanpa entri izin menggagalkan tes.
- **Diperbaiki (Rendah):** pesan `FUNDS` eksperimen memuat sisa dana tes seluruh toko ke akun terbatas produk tanpa `ads.read`; `held.conclude_pass` membocorkan status bukti minimum. Perbaikan di `server/produk/experiments.ts`, tes regresi di berkas tes yang sama.
- **Saat itu belum diperbaiki:** R-11 (Sedang), R-12 dan R-13 (Rendah). Status terkini ada di tabel bagian 3.

## 3b. Tinjauan ketiga: after-sales, Peta Produk dan permukaan menyeluruh (Agen V, 22 Des 2026)

Rincian: [catatan/agen-V-keamanan-3.md](catatan/agen-V-keamanan-3.md). Tinjauan kode dan tes lokal, bukan uji penetrasi. Tidak ada temuan Tinggi atau Sedang. Cabang `agen/woowa-adaptor` ditinjau terpisah di bagian 3c.

| ID | Temuan | Tingkat | Status dan bukti |
|---|---|---|---|
| R-14 | Matcher `proxy.ts` melewati jalur yang memuat titik: segmen dinamis API lolos dari penjaga CSRF dan CSP, halaman seperti `/kontak/a.b` tanpa CSP. Eksploit nyata hampir tidak ada (ID berupa UUID, rute CRM punya `checkMutation`, cookie `SameSite=Lax`). | Rendah | **Diperbaiki.** `keamanan.test.ts`. |
| R-15 | Pemeriksaan ulang SSE memperbarui `last_seen_at`, jadi tab yang dibiarkan terbuka tidak pernah kena batas menganggur (waktu itu 60 menit, sejak 24 Des 2026 3 jam). | Rendah | **Diperbaiki.** Perilaku berubah: tab terbuka tanpa aktivitas kini keluar setelah 3 jam. Muat ulang data akibat perubahan tidak lagi dihitung aktivitas (R-45). `otorisasi-rute.test.ts`. |
| R-16 | Daftar dan detail alur menampilkan jumlah peserta seluruh toko ke akun PIC (angka saja). | Rendah | **Diperbaiki.** `otorisasi-rute.test.ts`. |
| R-17 | Peran dengan `maps.edit` (tanpa `maps.activate`) bisa mengganti nama dan deskripsi tema yang sedang aktif tanpa aktivasi. | Rendah | **Diperbaiki** (403, hanya pemilik). `otorisasi-rute.test.ts`. |
| R-18 | Rentang tanggal tidak sah di simulasi/ringkasan peta dan CSV tag berisi byte NUL membalas 500. | Rendah | **Diperbaiki** (422 / pesan jelas). `otorisasi-rute.test.ts`, `peta-produk.test.ts`. |
| R-19 | Hapus data pelanggan tidak membersihkan `contact_tags` (teks bebas) dan `contact_replies` (ID pesan dari penyedia). | Rendah | **Diperbaiki.** `retensi-pg.test.ts`. |
| R-20 | `contact_replies` tidak masuk kebijakan retensi: jejak dan waktu balasan disimpan tanpa batas. | Rendah | **Diperbaiki.** Ikut masa simpan "riwayat pesan" (usulan 365 hari, menunggu keputusan B4). `retensi-pg.test.ts`. |

## 3c. Tinjauan adaptor WooWa nyata dan webhook masuk (Agen V, 22 Des 2026, `c5ec18a`)

Berkas Agen W tidak diubah; temuan diteruskan ke orchestrator. Tabel pertama adalah temuan pada `c5ec18a`; status sesudah perbaikan ada di tinjauan ulang di bawahnya.

| ID | Temuan | Tingkat | Saran perbaikan |
|---|---|---|---|
| R-21 | Kunci duplikat webhook memakai `msg_id` atau field `id` apa pun (`hash(nomor:id)`), dan diperiksa sebelum kata STOP. Bila `id` pada payload nyata tetap per percakapan atau perangkat, STOP sesudah pesan pertama dijawab `duplikat` dan nomor tidak diblokir. Dibuktikan dengan tes sementara (`id` = `<nomor>@c.us`, "halo" lalu "STOP": 0 blokir). Bentuk payload nyata belum diketahui. | Sedang | Masukkan teks ke kunci, atau proses STOP sebelum cek duplikat (`stopDestination` sudah aman diulang, kunci bukti perlu memuat teks). Tambah tes regresi. |
| R-22 | Token webhook ada di path dan ikut tercatat di access log nginx (`deploy/nginx/staging.conf.template`, `location /api/webhooks/`). | Rendah | `location /api/webhooks/woowa/` dengan `access_log off` (tetap dengan `limit_req`); periksa error log dan log proksi lain. |
| R-23 | Token bocor berarti pemegangnya bisa memblokir nomor apa pun di semua toko (`message_blocks` tidak bisa dihapus, tidak ada jalur buka blokir) dan memalsukan balasan yang memicu tugas/alur. | Rendah | Rotasi bila dicurigai; pemilik menerima risiko ini atau dibuat jalur buka blokir khusus pemilik. |
| R-24 | Balasan dicatat di semua toko tempat nomor terdaftar dan bisa memicu alur `message.replied` toko lain. | Rendah | Ikat token ke toko sebelum ada toko dengan nomor WooWa sendiri. |
| R-25 | Token webhook hanya diperiksa panjangnya (≥ 32); `xxxx…` diterima di live. | Rendah | Pakai `weakSecretReason` di live. |
| R-26 | Pembatas 120/menit per IP berlaku sebelum cek token, padahal semua webhook sah datang dari satu IP. Lonjakan balasan dijawab 429 dan perilaku ulang WooWa tidak diketahui, jadi STOP bisa hilang. | Rendah | Batasi hanya permintaan bertoken salah; biarkan proksi membatasi laju total. |

Sudah cukup di `c5ec18a`: perbandingan token waktu-konstan dengan rotasi (`_PREVIOUS`); token salah dijawab 404 seperti rute tak ada; isi dibatasi 64 KB; galat tidak dikembalikan dan isi pesan tidak disimpan (hanya bentuk payload); kontak tidak pernah dibuat dari webhook; `key` hanya di body permintaan, tidak pernah ke log atau galat, `redirect: "error"`, alamat terkunci ke `notifapi.com` di live; adaptor nyata hanya bila live, `WOOWA_SEND_ENABLED`, `CONNECTORS_ENABLED` dan `WOOWA_API_KEY`; pesan bermode simulasi ditahan (`SIMULATION_ONLY`); rekonsiliasi status dibatasi toko; skrip `woowa:cek-kontrak` hanya mencetak bentuk.

### Tinjauan ulang `9b9b117` (perbaikan di `a705562`)

Diuji di worktree terpisah: typecheck, lint, unit 766, integrasi 410, build lulus. E2E tidak dijalankan.

| ID | Status |
|---|---|
| R-21 | **Diperbaiki.** Kunci = `hash(nomor, id, teks)` + tanggal. Ulangan hanya dicatat sesudah diproses, jadi STOP kedua yang sama persis di hari yang sama aman (nomor sudah diblokir, blokir tidak bisa dihapus). |
| R-22 | **Diperbaiki untuk nginx** (`deploy/nginx/`): `location /api/webhooks/woowa/` dengan `access_log off` dan `error_log … crit`, juga di server port 80. Diuji dengan `nginx:stable`: baris log bertoken dari 204 menjadi 0 (normal, isi besar, banjir `limit_req`, upstream mati, port 80). Caddy (`deploy/caddy/Caddyfile`): URI disamarkan di log galat; dengan `caddy:2`, baris bertoken dari 5 menjadi 0. `Caddyfile.berkas` disamakan dan diuji terpisah (juga 5 menjadi 0). |
| R-23 | Diterima sebagai risiko (keputusan orchestrator). |
| R-24 | **Diperbaiki** (`b7108dc`): token webhook terikat satu toko lewat `WOOWA_WEBHOOK_STORE`; balasan hanya dicatat di toko itu, STOP tetap berlaku di semua toko. Kunci kirim WooWa (`WOOWA_API_KEY`) tetap global. |
| R-25, R-26 | **Diperbaiki.** |
| R-27 (Sedang) | **Diperbaiki** (`87d8a07`): pengirim diambil dari kandidat pertama yang benar-benar nomor. Sisa (Rendah): bila `from` berisi `…@lid` dan satu-satunya nomor lain adalah nomor perangkat, STOP tercatat ke nomor perangkat (dibuktikan dengan tes sementara). Ditutup dengan contoh payload nyata (bagian 6). |
| R-28 (Rendah) | **Diperbaiki** (`87d8a07`): penolakan pemutus tidak menambah `attempts`; yang ke-5 pada pesan yang sama gagal `GATE_EXHAUSTED`. Sisa (dari baca kode): 429/404 yang berlangsung berjam-jam menggagalkan pesan satu per satu walau penyebabnya akun; pantau kode itu. |

Status R-24, R-27 dan R-28 diperbarui pada `f38072a`: lint, typecheck, unit 795, integrasi 429, build lulus. E2E tidak dijalankan. Henti darurat otomatis (`b7108dc`: kunci ditolak 3 kali beruntun atau perangkat terputus) memakai pemulihan yang sama dengan henti manual, jadi terkena batasan `unknown` di bagian 6.

Pemutus sudah cukup untuk hal lain: tidak ada kirim ganda (4xx berarti belum diterima, klaim pesan atomik di database), tidak ada putaran panas (pesan ditahan 15 menit). Keadaannya per proses, jadi worker utama dan `worker:woowa` masing-masing bisa mencoba sekali (atau 3 hasil tidak diketahui) sebelum berhenti.

## 3d. Tinjauan "WooWa siap kirim" (Agen V, `agen/woowa-siap-kirim` `f7ddcf0`)

Isi: putusan pesan `unknown`, jam kirim per jenis, saklar kirim nyata per alur, migrasi 1080, tujuh rute baru. Diuji di worktree sesudah digabung dengan main: lint, typecheck, unit 812, integrasi 450 (termasuk 2 probe sementara), build lulus. E2E tidak dijalankan.

Tidak ditemukan: jalur menyalakan kirim nyata tanpa pemilik dengan MFA segar atau di luar live, akses silang toko di rute baru, atau pelonggaran STOP dan larangan kirim 21.00–08.00. Jam 21.00 hanya berlaku untuk template informasi yang isinya tetap di kode.

| ID | Temuan | Tingkat | Status |
|---|---|---|---|
| R-29 | Hapus data pelanggan tidak mengosongkan `messages.resolution_note` (bukti dan alasan teks bebas, bisa memuat nama). Teks yang sama masuk `audit_log`, yang tidak bisa dihapus. Terbukti dengan probe. | Sedang | **Diperbaiki** (`19cda47`): catatan dikosongkan saat hapus data; audit hanya mencatat putusan dan `has_evidence`. |
| R-30 | Saklar dimatikan saat satu pesan sedang dikirim lalu ditolak sementara: pesan antre lagi bermode `production` dan terkirim. Terbukti dengan probe. | Rendah | **Diperbaiki** (`19cda47`): saklar diperiksa lagi saat klaim kirim; pesan kembali ke simulasi. |
| R-31 | Pemilik bisa memasukkan nomor pelanggan sebagai nomor uji; audit hanya mencatat jumlah nomor, bukan nomornya atau tujuan uji. | Rendah | **Diperbaiki** (`6f2a4e6`): nomor yang tercatat sebagai kontak di toko mana pun ditolak saat disimpan dan diuji; audit mencatat nomor uji dan tujuan (tersamar + 8 karakter HMAC). Nomor tim yang pernah memesan ikut ditolak. |

Cek ulang `c0b236b` (sudah memuat main): lint, typecheck, unit 812, integrasi 453, build lulus; probe R-30 dari tinjauan pertama kini berakhir `simulation` dengan satu kali kirim. E2E tidak dijalankan.

`6f2a4e6` (perbaikan R-31): lint, typecheck, unit 812, integrasi 454, build lulus. Pesan yang sedang `sending` saat saklar dimatikan tetap bisa keluar.

Diketahui dan dicatat Agen AA: saklar tidak mati saat versi alur diganti, sehingga isi baru tidak diuji ulang (mengaktifkan versi tetap butuh pemilik dengan MFA).

## 3e. Lintasan akhir "semua saklar menyala" (Agen V, main `067f08e`)

Asumsi: live, `CONNECTORS_ENABLED`, `WOOWA_SEND_ENABLED`, katalog Scalev tersinkron, saklar kirim nyata per alur menyala, jam layanan dilonggarkan. Yang dilihat: rate limit dengan webhook dan SSE; katalog dengan Peta Produk dan kirim nyata; henti darurat dengan saklar dan Buka kembali; hapus data dengan tabel migrasi 1030, 1050, 1080. Berdasarkan baca kode dan tes lokal, tanpa konektor nyata.

| ID | Temuan | Tingkat | Status |
|---|---|---|---|
| R-32 | Tawaran yang sudah antre tetap dibuat (dan dikirim bila saklar menyala) walau produk targetnya hilang di Scalev atau dijeda. Terbukti dengan tes. | Sedang | **Diperbaiki**: antrean menunggu, tangga di bawahnya boleh jalan. |
| R-33 | Hapus data tidak mengosongkan `messages.provider_ref` dan `message_events.provider_ref`. Bentuk `msg_id` WooWa belum diketahui; bila memuat nomor, nomor itu tertinggal. | Rendah | **Diperbaiki** (`agen/woowa-celah-rendah`, migrasi 1090): `messages.provider_ref`, `message_events.provider_ref` dan `event_key`, serta `woowa_flow_tests.provider_ref` (nomor bertopeng sama) dikosongkan, apa pun bentuk `msg_id`. Trigger menolak isi ulang dari kiriman yang sedang berjalan. Bukti: tes integrasi "R-33". |
| R-34 | Nomor uji internal disimpan polos di `woowa_policy` (identitas pelanggan disimpan terenkripsi) dan tidak disentuh hapus data. Sejak `6f2a4e6` kontak ditolak saat disimpan, tetapi nomor yang menjadi kontak belakangan tetap tersimpan (uji kirimnya ditolak). | Rendah | **Diperbaiki**: disimpan terenkripsi (`encryptValue`, AES-256-GCM, `IDENTITY_KEY`) dan dibuang saat data pemilik nomor dihapus. Migrasi 1090 membuang daftar polos lama; pemilik mengisinya lagi. Bukti: tes integrasi "R-34". Daftar per broadcast ditutup di R-39. |
| R-35 | Sesudah Buka kembali, antrean bermode produksi terkirim; pesan pascabeli dan alur umumnya tidak kedaluwarsa, jadi bisa sampai berhari-hari terlambat. | Rendah | **Diperbaiki**: bila antrean nyata > 15 menit (broadcast selalu; pesan alur hanya saat ada saklar menyala), Buka kembali menolak (`STALE_QUEUE`) sampai pemilik memilih; bawaan di layar: pesan alur kembali ke simulasi, broadcast dibatalkan. Pilihan dan jumlah masuk audit. Bukti: tes integrasi "R-35", e2e p8. |
| R-36 | Batas nginx `/api/webhooks/` (20/dtk, burst 40 per IP) menolak dengan 503. Perilaku kirim ulang WooWa belum diketahui, jadi STOP saat lonjakan bisa hilang. | Rendah | **Diperbaiki** (nginx): `/api/webhooks/woowa/` punya zona sendiri 100/dtk burst 200; `nginx -t` lulus (nginx:stable). Caddy tidak punya pembatas laju; `caddy validate` lulus. Bukti: `tests/unit/proksi-webhook.test.ts`. Belum dipasang di server. |
| R-39 | Nomor uji internal per broadcast (`broadcasts.internal_numbers`) tersimpan polos dan tidak disentuh hapus data. | Rendah | **Diperbaiki** (migrasi 1091): disimpan terenkripsi; hapus data mengeluarkan nomornya juga dari broadcast terjadwal (pemicu hanya mengizinkan pengurangan). Daftar polos lama dikosongkan. Bukti: tes integrasi "R-39". |

Diperiksa tanpa temuan: webhook dengan token sah tidak kena pembatas aplikasi; henti darurat, jeda dan batal dikecualikan dari batas laju; pemeriksaan ulang SSE tidak memakan kuota; penerapan katalog hanya di live; hapus data mencabut izin sehingga perencana menutup antrean tawaran kontak itu.

## 3f. ID berbasis urutan pada pembatasan cakupan (Agen V, `agen/kontak-id-stabil`)

| ID | Temuan | Tingkat | Status |
|---|---|---|---|
| R-37 | Pembatasan PIC memakai indeks urut kontak: grant menghitungnya saat autentikasi, order saat dimuat. Kontak yang disisipkan di depan urutan (impor, hapus data mengosongkan `external_id`) membuat PIC melihat order kontak lain. Terbukti dengan tes. | Sedang | **Diperbaiki**: cakupan dan data memakai UUID kontak. `contact.id` di detail order berubah dari `contact-<nomor>` menjadi `contact-<uuid>` (PostgreSQL). |
| R-38 | Sama untuk produk: varian baru dari sinkron katalog menggeser `product-N`, sehingga akun yang dibatasi per produk melihat order produk lain. Terbukti dengan tes. | Sedang | **Diperbaiki**: penyaringan cakupan memakai UUID produk. |

Sisa: `product-N` di URL, filter dan target tetap berbasis urutan. Tautan tersimpan bisa menunjuk produk lain sesudah katalog berubah (bukan kebocoran cakupan), dan selama satu permintaan nama produk pada baris order bisa bergeser.

## 3g. Operator tunggal, reset MFA darurat, PWA dan pita alarm (Agen AE, `agen/operator-tunggal`)

| Risiko | Mitigasi | Sisa |
|---|---|---|
| Satu orang membuat sekaligus menyatakan rekonsiliasi Meta cocok; salah ketik atau angka yang diatur tidak tertangkap orang kedua | Hanya bila tidak ada pengguna aktif lain yang berhak meninjau akun iklan itu; selisih nol dan data tidak berubah tetap wajib; kode MFA baru per tinjauan; kolom `self_review` dan audit; constraint empat mata tetap menolak tanpa tanda itu; pengguna keuangan kedua mengembalikan empat mata otomatis | Tidak ada pemeriksaan independen. Pemilik yang menonaktifkan pengguna keuangan lain bisa meninjau sendiri (terlihat di audit) |
| Pembajak sesi meninjau sendiri | Kode TOTP sekali pakai di permintaan, pembatas laju MFA per pengguna | Pemegang sandi **dan** authenticator tetap bisa |
| Satu akun tanpa pemilik cadangan terkunci | `ops:mfa-reset` dari shell: butuh TTY, ketik ulang login, cabut semua sesi, audit `mfa.emergency_reset` | Akses shell server = bisa mengambil alih akun. Lindungi SSH dengan kunci dan 2FA penyedia VPS. Antara reset dan daftar ulang, sandi saja cukup: daftar ulang segera |
| PWA menyimpan data bisnis atau PII di HP | Service worker hanya menyimpan `offline.html` dan satu ikon; tidak menyimpan `/api/**` atau halaman aplikasi; diuji di e2e (isi cache) | Sesi tetap hidup di HP sampai kedaluwarsa: kunci layar HP wajib, keluar bila HP dipinjamkan |
| Alarm tidak terlihat (tanpa kanal luar, ralat B5.1) | Pita merah di semua halaman, termasuk saat pemeriksaan alarm berhenti | Tidak ada pemberitahuan bila aplikasi tidak dibuka; butuh pemantau luar terhadap `/api/v1/health` |

## 3h. Tinjauan keempat: delta sesudah `d915756` sampai `e109f48` (Agen AH, `agen/keamanan-4`)

Lingkup: tinjau sendiri rekonsiliasi, reset MFA darurat, health publik, PWA dan pita alarm, gross profit dan Di luar iklan, audit pixel, nilai pembelian Meta, deploy egress, rute baru. Tinjauan kode dan tes lokal, tanpa jaringan penyedia, tanpa deploy; bukan uji penetrasi. Rincian: [catatan/agen-AH-keamanan-4.md](catatan/agen-AH-keamanan-4.md).

| ID | Temuan | Tingkat | Status dan bukti |
|---|---|---|---|
| R-40 | Penguncian percobaan bisa dilewati dengan permintaan serentak: semua membaca bucket sebelum satu kegagalan tercatat. Terbukti dengan tes: 20 dari 20 tebakan sandi (atau kode MFA saat login) diperiksa, bukan 5; verifikasi MFA sesi (dipakai tinjau sendiri) 8 dari 12. Kode login ini lebih tua dari delta. | Sedang | **Diperbaiki**: login antre per akun di proses web; `confirmMfaCode` memakai kunci advisory per pengguna. `operator-tunggal-pg.test.ts`. Sisa: antrean login per proses (satu replika web sekarang); batas per IP untuk akun yang berbeda-beda masih bisa terlampaui serentak. |
| R-41 | Angka raksasa di `action_values` Meta (≥ 1e16) melewati `numeric(20,4)` dan menggagalkan seluruh sinkron belanja; di audit pixel menjadi `"Infinity"`. | Rendah | **Diperbaiki**: di atas 1e15 dibaca "belum diketahui". `pixel-audit.test.ts`. |
| R-42 | `POST /ads/outside/pixel-audit` memakai batas mutasi 60/menit, padahal tiap panggilan bisa sampai 400 permintaan ke Scalev. | Rendah | **Diperbaiki**: kelas impor (10/jam). `rate-limit.test.ts`. |
| R-43 | `GET /api/v1/health` publik menjalankan dua kueri per permintaan tanpa batas; banjir bisa menghabiskan koneksi database. | Rendah | **Diperbaiki**: permintaan serentak berbagi satu pemeriksaan. `migrasi-tertunda.test.ts`. Nomor migrasi tetap terlihat publik (dipakai operator); proksi belum membatasi laju rute ini. |
| R-44 | Audit pixel tidak menyaring toko. Bila kunci API Scalev satu toko juga mengembalikan order toko lain, agregatnya tercampur dan terlihat oleh `ads.read` toko itu. | Rendah | **Terbuka**: perlu dibuktikan di akun asli (catatan Agen AG butir 3). Dampak nol selama satu toko. |
| R-45 | Pita alarm memuat ulang pada event `source` di semua halaman pemilik, sehingga tab yang ditinggal terbuka terus memperbarui sesi (perluasan perilaku R-15) sampai batas mutlak 12 jam. Jalur lain yang sama: `router.refresh()` kerangka halaman, muat ulang data akibat event, polling cadangan dan sambung ulang SSE. | Rendah | **Diperbaiki** (`agen/keamanan-sisa`): pita alarm (`?peek`), muat ulang akibat event dan polling cadangan (header `x-ng-latar`), aliran SSE dan render server tidak memperpanjang sesi; hanya permintaan dari tindakan pengguna. **Perilaku berubah:** layar Ringkasan yang hanya ditonton keluar setelah 3 jam (keputusan pemilik 24 Des 2026; sebelumnya 60 menit). Bukti: `p4-sesi-latar.spec.ts` (merah sebelum perbaikan), `otorisasi-rute.test.ts` "R-45". |
| R-46 | Lapis pengaman jaringan hanya menahan worker. Kontainer web punya jalan keluar lewat jaringan `edge`, jadi "Periksa sekarang" dan sinkron katalog dari web hanya ditahan flag env. | Info | Perilaku sejak awal; catat saat menilai "konektor mati". |

Diperiksa dan dinilai cukup:
- **Tinjau sendiri:** wajib kode baru (TOTP terpakai ditolak, tes), bucket percobaan sama dengan login, hanya bila peninjau aktif tinggal dia (peninjau non-pemilik boleh hanya bila tidak ada pemilik aktif di toko tertaut), constraint basis data tetap menolak tanpa `self_review`. Peninjau kedua yang ditambahkan tepat di tengah transaksi tidak tertangkap (jendela milidetik, penambahan pengguna hanya dari server); tidak diubah.
- **`ops:mfa-reset`:** cek TTY bisa dipalsukan siapa pun yang sudah punya shell, jadi itu pencegah salah pakai, bukan batas keamanan (shell sudah bisa mengubah database). Audit `mfa.emergency_reset` tercatat, semua sesi pengguna itu dicabut (tes).
- **PWA:** service worker hanya menyimpan `offline.html` dan satu ikon; navigasi dari jaringan; CSP produksi tanpa `unsafe-eval`; pita alarm hanya dirender dan dilayani untuk `settings.read`.
- **Gross profit, Di luar iklan, ekspor:** izin ditegakkan di API (`finance.read`, `ads.read`), akun terbatas tidak mendapatnya, respons `private, no-store`, SSE tanpa angka. Fee hanya masuk lewat webhook bertanda tangan atau API baca; nilai negatif atau cacat menjadi "tertunda".
- **Audit pixel:** yang disimpan dan dicatat hanya agregat; token tidak masuk URL dan disamarkan dari ringkasan galat; `settings.write` dengan MFA segar.
- **Deploy:** egress opt-in, DB tanpa port terbit, worker bawaan hanya di jaringan internal (`deploy-compose.test.ts`; `docker` tidak dijalankan).
- **Rute baru:** `pixel-audit`, `ads/outside` dan `health` tercantum di ATURAN `otorisasi-rute.test.ts`; mutasi baru lewat batas laju.

## 3i. Sandi sementara lewat chat Hermes (`agen/sandi-sementara`)

| ID | Risiko | Tingkat | Penanganan |
|---|---|---|---|
| R-47 | Sandi sementara lewat chat Hermes (dan bisa tertinggal di riwayat chat atau log agen). Siapa pun yang membacanya sebelum pemilik bisa masuk. | Sedang | **Dikurangi**: hanya satu kali masuk (login kedua ditolak "sudah dipakai", jadi pemakaian oleh orang lain ketahuan), kedaluwarsa 24 jam (sesi yang belum mengganti ikut berakhir), sesi hanya bisa ganti sandi, MFA dan keluar, sesi lama dicabut, audit tanpa sandi. Akun yang sudah ber-MFA tetap butuh kode authenticator. Bukti: `sandi-sementara.test.ts`, `otorisasi-rute.test.ts`, `p4-sandi-sementara.spec.ts`. |

**Sisa risiko R-47:** akun yang **belum** ber-MFA (login pertama) bisa diambil alih oleh pembaca sandi yang lebih cepat, termasuk mendaftarkan authenticator miliknya. Ketahuan karena pemilik ditolak masuk; dipulihkan dengan `--sementara --reset-mfa` (R-50), tanpa terminal. Karena itu pemilik menunggu di depan layar saat sandi dikirim, langsung mengganti dan mendaftarkan MFA, lalu menghapus pesan chat. Hermes punya akses shell dan database, jadi ia bagian dari lingkup tepercaya; mekanisme ini tidak melindungi dari Hermes yang disalahgunakan.

## 3j. Audit serangan sandi sementara (Agen AJ, `agen/sandi-sementara`)

Uji lokal dari sisi penyerang di internet. Bukan uji penetrasi. Rincian dan tabel serangan: [catatan/agen-AJ-audit-sandi.md](catatan/agen-AJ-audit-sandi.md).

| ID | Temuan | Tingkat | Status dan bukti |
|---|---|---|---|
| R-48 | Sesi pemilik tanpa MFA bisa membaca keuangan, kontak dan order: izin baca bukan aksi sensitif, jadi sandi saja cukup untuk mengambil data dari internet. Login juga tidak meminta kode bila `users.mfa_required=false` walau authenticator terdaftar. | Tinggi | **Diperbaiki**: pemilik selalu wajib MFA. Sesi pemilik tanpa bukti MFA tanpa izin; hanya rute MFA (dan ganti sandi bila sementara) yang dilayani, halaman dialihkan ke `/masuk/mfa`. `serangan-sandi.test.ts`, sapuan semua rute di `otorisasi-rute.test.ts`, `p4-sandi-sementara.spec.ts`. Peran lain tidak berubah. Demo tidak memakai MFA. |
| R-49 | Login dengan sandi lama yang sedang berjalan saat sandi diganti atau sandi sementara diterbitkan tetap membuat sesi sesudah semua sesi dicabut. | Sedang | **Diperbaiki**: baris pengguna dikunci dan hash dicocokkan lagi di transaksi pembuatan sesi. `serangan-sandi.test.ts`. |
| R-50 | Authenticator yang didaftarkan penyerang bertahan pada penerbitan ulang sandi; pemilik terkunci, dan `ops:mfa-reset` butuh terminal yang tidak dipakai pemilik. | Sedang | **Diperbaiki**: `--sementara --reset-mfa` (audit `mfa.emergency_reset`); tanpa bendera itu CLI menampilkan sejak kapan MFA terdaftar. `serangan-sandi.test.ts`. Sisa: siapa pun yang bisa menyuruh Hermes dan membaca chatnya bisa mengambil alih akun. |
| R-51 | Form masuk dan ganti sandi tanpa `method`: submit sebelum JavaScript siap menjadi GET, sandi masuk URL (log proksi, riwayat browser). | Sedang | **Diperbaiki**: `method="post"`. Terbukti merah lalu hijau di `p4-sandi-sementara.spec.ts`. |
| R-52 | Siapa pun yang tahu login bisa terus mengunci akun itu dengan sandi salah (penguncian sampai 15 menit per putaran). Satu-satunya pengguna adalah pemilik. | Rendah | **Terbuka**, konsekuensi penguncian per akun. Login pemilik jangan dipublikasikan; bila terjadi, batasi alamat penyerang di proksi. |

## 3k. Pemisahan peran database (Agen AL, `agen/peran-db`, R-01)

| Peran login | Dipakai | Hak | Batas waktu (statement / idle dalam transaksi / lock) |
|---|---|---|---|
| `ngajigaes` (`POSTGRES_USER`) | layanan `db` dan `roles`, pemulihan backup | superuser | bawaan server |
| `ngajigaes_migrate` | `migrate`, `seed` | pemilik database, skema dan objek; `CREATEROLE`; bukan superuser | tanpa batas |
| `ngajigaes_app` | web, backup | DML; tabel append-only hanya SELECT dan INSERT; tanpa DDL, TRUNCATE, TEMP | 30 dtk / 60 dtk / 10 dtk |
| `ngajigaes_worker` | tiga worker | hak `ngajigaes_app` + `ng_purge_runner` | 5 mnt / 5 mnt / 30 dtk |

- Migrasi `1160_peran_aplikasi.sql` membuat peran (tanpa sandi), memasang batas waktu bila peran belum punya, dan fungsi `ng_apply_role_grants()`. Runner memanggil ulang fungsi itu setelah migrasi baru, jadi tabel baru ikut ter-grant dan tabel append-only baru ikut ditutup.
- `npm run db:roles` (superuser) mengisi sandi dari env, memindahkan kepemilikan objek lama ke `ngajigaes_migrate` dan memasang grant. Menolak dijalankan bukan superuser. Aman diulang.
- Dibuktikan lokal (PostgreSQL 16): `tests/integration/peran-db.test.ts` (24 tes), seluruh suite integrasi berjalan dengan peran aplikasi, P4 e2e dengan web berperan aplikasi, latihan restore, simulasi naik dari database produksi berperan superuser dengan web mode live. **Belum dibuktikan**: compose di kontainer, VPS, PostgreSQL selain 16.
- Batas: batas waktu peran adalah nilai awal sesi; SQL yang disuntikkan bisa menaikkannya untuk sesinya sendiri (`SET statement_timeout = 0`). Ia melindungi dari kueri macet, bukan dari penyerang. Peran aplikasi masih bisa UPDATE dan DELETE pada tabel biasa (order, pembayaran): itu dijaga kode, trigger dan backup, bukan grant. Daftar tabel yang ditutup diturunkan dari nama empat fungsi pelindung; pelindung append-only baru dengan nama fungsi lain harus ditambahkan ke `ng_apply_role_grants()`.

Prosedur operator: [catatan/agen-AL-peran-db.md](catatan/agen-AL-peran-db.md).

## 3l. Tinjauan akhir sebelum konektor live (Agen AN, `agen/keamanan-live`)

Cakupan: webhook Scalev, tarik API Scalev, sinkron Meta, Pengaturan > Integrasi, proksi, kontainer produksi, backup. Sudut pandang: penyerang dari internet dan sesi owner yang dicuri. WooWa hanya diperiksa agar tidak bisa aktif tanpa sengaja. Tidak ada temuan Critical atau High. Diperiksa dari kode, tes dan berkas deploy; **belum di server, belum terhadap Scalev atau Meta nyata, tanpa uji penetrasi eksternal**.

| ID | Temuan | Tingkat | Status |
|---|---|---|---|
| R-53 | Tujuan dan nama rahasia kunci API bisa dibelokkan: `capabilities.api_base` atau `SCALEV_API_BASE_URL` menerima host https mana pun, dan `secret_ref` di DB bisa menunjuk env lain (mis. `SESSION_SECRET`) yang lalu terkirim sebagai header Bearer. Prasyarat: akses tulis DB atau env (skema Pengaturan sudah membatasi awalan). | Sedang | **Diperbaiki**: host terkunci `api.scalev.com` tanpa port atau userinfo; referensi wajib `env:SCALEV_*` dan `env:META_*` (`keamanan-live.test.ts`). |
| R-54 | Koneksi Scalev yang dimatikan masih dipanggil pekerjaan yang sudah antre. | Rendah | **Diperbaiki**. |
| R-55 | ID toko Scalev berisi daftar dipisah koma melewati cek toko ganda. | Rendah | **Diperbaiki**: koma ditolak. |
| R-56 | Kontainer `backup` (punya jalan keluar) memegang rahasia Scalev, Meta dan WooWa lewat `env_file`. | Rendah | **Diperbaiki**: dikosongkan di compose produksi (`deploy-compose.test.ts`). Bukti server: README-produksi bagian 9 butir 12. |
| R-57 | Proksi produksi tidak membatasi laju `POST /api/v1/session`. Login acak serentak memaksa banyak hitungan scrypt di VPS bersama. | Sedang | **Diperbaiki di repo** (`host-production.conf.example`, 2/dtk burst 10, diuji sebagai teks). `nginx -t` belum dijalankan. **Harus dipasang di server**: bagian 9 butir 9. |
| R-58 | Dua toko dengan kunci API akun Scalev yang sama: tarik ulang dan rekonsiliasi memasukkan semua order akun ke tiap toko. Omzet bisa terhitung dua kali antar toko. Perluasan R-44. | Sedang | **Dikurangi** (`agen/keamanan-sisa`). Contoh tersanitasi dan kontrak di repo tidak memuat field toko pada respons order, jadi tidak disaring per order; koneksi live toko kedua dengan nama referensi atau nilai kunci yang sama ditolak saat disimpan (`SHARED_API_KEY`, pesan di Pengaturan), saat tarik ulang diminta, dan di `runScalevReconcile` sebelum API dipanggil (koneksi yang lebih lama tetap jalan). Bukti: `integrasi-koneksi-pg.test.ts` "R-58". **Sisa:** dua kunci berbeda dari satu akun Scalev tidak terdeteksi; README-produksi bagian 9 butir 21 tetap berlaku. Penyaring per toko menunggu respons order nyata yang memuat field toko. |
| R-59 | Kontainer dengan jalan keluar (`app`, worker dengan `$EG`, `backup`) tidak dibatasi per host. Yang dibutuhkan hanya `api.scalev.com:443`, `graph.facebook.com:443`, `<id-akun>.r2.cloudflarestorage.com:443`. `worker-woowa` mendapat egress yang belum dipakai. | Rendah | **Disiapkan, belum dipasang** (`agen/keamanan-sisa`): `docker-compose.batas-egress.yml` + `scripts/proksi-keluar.mjs` (hanya CONNECT:443 ke host yang diizinkan; akun R2 dari env). `worker` dan `backup` jadi internal saja, NAT `edge` dimatikan, `worker-woowa` tanpa egress. Bukti lokal: `proksi-keluar.test.ts`, `deploy-compose.test.ts`, uji Docker 29 dengan internet tiruan (lewat proksi: host diizinkan 200, host lain 403; langsung: gagal; NAT menyala sebagai pembanding: tembus; port terbit tetap hidup; rclone patuh proksi). **Sisa:** belum di VPS; `rilis-produksi.sh` belum mengenal berkas ini (pasang sesudah disesuaikan); akses kontainer ke layanan host dan situs lain tidak dibatasi. Pasang dan cabut: README-produksi bagian 8c. |
| R-60 | Kode balasan webhook (503 belum ada koneksi atau rahasia, 409 multi koneksi, 401) memberi tahu keadaan konfigurasi. Tanpa data atau rahasia. | Info | **Diterima**: 503 membuat Scalev mengulang sehingga event tidak hilang. |
| R-61 | Sesi owner curian membaca semua data sampai 3 jam menganggur atau 12 jam; dalam jendela kode authenticator juga bisa mengubah pengaturan dan mengekspor. Tidak ada tombol cabut sesi di UI. | Info | **Diterima**: ganti sandi di `/masuk/sandi` (mencabut sesi lain) atau `aktivasi:atur-sandi` (README-produksi bagian 9). |
| R-62 | `backup` masih memegang rahasia aplikasi (`SESSION_SECRET`, `MFA_ENCRYPTION_KEY`, `IDENTITY_KEY`) sambil punya jalan keluar dan token R2 bucket bersama. | Rendah | **Diperbaiki di repo** (`agen/keamanan-sisa`): skrip backup, restore dan `ops:*` tidak membacanya (grep: hanya `src/server/env.ts`, `auth`, `woowa` yang membaca, tidak diimpor skrip itu), jadi dikosongkan di `backup` produksi dan staging (staging juga mengosongkan rahasia konektor). Bukti: `deploy-compose.test.ts`, `docker compose config` (nilai efektif kosong), `ops:drill` lulus dengan `APP_MODE=live` tanpa ketiganya. Di server: README-produksi bagian 9 butir 12. |
| R-63 | Perangkat tepercaya (keputusan MZ 24 Des 2026): browser yang pernah lolos kode boleh masuk cukup sandi selama 30 hari. Browser curian bersama sandinya bisa masuk dan membaca data tanpa authenticator. | Sedang | **Diterima pemilik.** Pembatas: token 32 byte, hanya sha256 di `trusted_devices` (migrasi 1230); cookie `__Host-ng_device` Secure, HttpOnly, SameSite=Lax; umur tetap 30 hari sejak dibuat, tidak diperpanjang; terikat pengguna; sandi, penguncian dan batas laju tetap berlaku; tidak memenuhi MFA segar (ubah pengaturan, ekspor dan aksi sensitif lain tetap meminta kode); semua perangkat dicabut oleh trigger saat hash sandi berubah, pengguna dinonaktifkan atau authenticator direset; daftar dan tombol cabut di `/masuk/mfa`. **Sisa:** mencabut perangkat tidak mengakhiri sesi yang sedang berjalan (maks 3 jam menganggur, 12 jam); untuk memutusnya ganti sandi. Token yang disalin dari browser berlaku di mesin lain bila sandinya juga diketahui. Tes: `perangkat-tepercaya.test.ts`, `p4-perangkat-tepercaya.spec.ts`. |

Untuk Hermes: jalankan `deploy/README-produksi.md` bagian 9 (mencakup R-56, R-57, R-58 dan langkah konektor). `CONNECTORS_ENABLED=false` tidak menghentikan penerimaan webhook; untuk itu pemilik menghilangkan centang "aktif" di Pengaturan atau menghapus URL di Scalev. Skema tanda tangan webhook (HMAC-SHA256 base64, header `x-scalev-hmac-sha256`) masih **asumsi** sampai satu event nyata lolos; bisa diubah lewat `NG_SCALEV_SIG_HEADER`, `NG_SCALEV_SIG_ENCODING`, `NG_SCALEV_SIG_PREFIX`.

Sudah diperiksa dan tidak diubah: tanda tangan dibandingkan timing-safe atas isi mentah; isi maksimal 256 KB; 415 untuk jenis lain; dedupe `unique_id` (replay tidak menimpa status lebih baru); karantina dibatasi 500 per jam; `redirect: "error"` pada klien Scalev dan Meta; galat disaring dari token; status integrasi hanya ada atau tidak; rute integrasi memakai toko dari sesi, butuh `settings.write` dan kode authenticator segar; tarik ulang dibatasi 10 per jam dan 90 hari, satu berjalan; order unik per toko dan `external_id`; ekspor CSV menolak rumus; CSP, frame, HSTS dan cookie `__Host-`; peran DB aplikasi tanpa DDL; WooWa butuh mode live, `WOOWA_SEND_ENABLED`, `CONNECTORS_ENABLED`, kunci dan saklar per alur, webhook masuknya 404 tanpa token kuat; awalan R2 dijaga; berkas env tidak masuk image; `npm audit --omit=dev` 0 temuan.

## 3m. Audit jalur kirim WooWa sebelum pesan nyata (Agen BA, `agen/audit-woowa-kirim`, 30 Des 2026)

Cakupan: adaptor, saklar, pengendali, worker, webhook masuk, broadcast, pengaturan, peran, jalan keluar. Basis `adf66eb` (nomor baris di kolom bukti mengacu ke commit itu). Diperiksa dari kode, tes lokal dan server tiruan loopback; **belum di server, belum dengan WooWa nyata, tanpa uji penetrasi**. Tidak ada temuan Critical.

| ID | Temuan dan bukti | Tingkat | Status |
|---|---|---|---|
| R-67 | Live dengan kirim mati memakai perekam otoritatif (`index.ts:25`, `tick.ts:29`): "periksa status" dan rekonsiliasi menjawab "tidak ditemukan", pesan nyata `unknown` antre lagi dan terkirim dua kali saat kirim dibuka. | High | **Diperbaiki**: perekam live tidak otoritatif dan tidak bisa mencari; worker hanya merekonsiliasi transport otoritatif. |
| R-68 | Blokir diperiksa pada `dest_key` saat antre (`pg.ts:371`, bisa `nophone:` atau nomor lama), kirim ke nomor terkini: nomor yang sudah STOP masih bisa menerima. | High | **Diperbaiki**: blokir dan frekuensi memeriksa kedua kunci; klaim menulis kunci nomor yang dituju. |
| R-69 | STOP atau henti darurat yang datang sesudah klaim tidak dihormati selama cek nomor dan jeda 3-8 dtk (`notifapi.ts:134`, `controller.ts:65`). | Medium | **Diperbaiki**: keadaan dihitung ulang tepat sebelum POST kirim. Sisa: perubahan selama POST berlangsung. |
| R-70 | STOP dari pengirim yang nomornya tidak terbaca (kontak tersimpan di ponsel) hanya dicatat `unrecognized` (`inbound.ts:115`); kirim jalan terus. | High | **Diperbaiki (gagal tertutup)**: bila kirim terbuka, semua pengiriman dihentikan sampai pemilik mencatat opt-out. **Sisa:** field pengirim payload nyata belum terbukti. |
| R-71 | Nama dari checkout masuk pesan apa adanya (`templates.ts:74`): nama `bit.ly/x` menjadi tautan dari nomor bisnis (nomor tidak diverifikasi, R-65). | Medium | **Diperbaiki**: hanya kata berbentuk nama, selain itu "Kak". |
| R-72 | Tautan broadcast boleh domain https apa pun (`broadcasts.ts:26`). | Medium | **Diperbaiki** untuk live: `WOOWA_LINK_HOSTS` diperiksa saat persetujuan dan saat klaim. Kosong = semua tautan ditolak. |
| R-73 | Broadcast "Uji internal" mengirim sungguhan tanpa saklar per alur; nomor uji broadcast diisi pembuat draf (bisa CS) dan layar persetujuan hanya menampilkan jumlahnya (`broadcasts.ts:71`). Penerima tetap dibatasi kontak berizin; persetujuan butuh pemilik + MFA. Dengan kirim mati, pesannya ditandai "diterima" oleh perekam. | Low | **Terbuka**. Pemilik periksa nomor sebelum menyetujui. |
| R-74 | Kuota harian dan jeda dihitung per toko dan per proses, kunci WooWa satu untuk semua (`pg.ts:414`): dua toko = kuota dua kali. Uji internal (proses web) punya jeda sendiri. | Low | **Terbuka**, selesaikan sebelum toko kedua mengirim (terkait R-24). |
| R-75 | Opt-out manual oleh CS hanya berlaku di toko itu (`pg-outbound.ts:91`); STOP lewat webhook lintas toko. | Low | **Terbuka**, keputusan pemilik. |
| R-76 | Status "sudah diuji" tidak gugur saat template atau versi alur berganti (`live-switch.ts:64`). Pesan produksi yang ditahan saat flag dimatikan lewat env akan keluar saat dinyalakan lagi. | Low | **Terbuka**, prosedur: matikan saklar sebelum ganti versi; sebelum menyalakan env lagi, henti darurat lalu Buka kembali dengan "antrean lama tidak dikirim". |
| R-77 | Perekam di live menyimpan nomor dan isi pesan di memori tanpa batas (`recording.ts:51`). | Low | **Diperbaiki** (`keepLog: false`). |
| R-78 | `docker-compose.batas-egress.yml` tidak memberi proksi ke `worker-woowa`: otomasi tidak bisa keluar, pesan menjadi `unknown`. | Medium | **Diperbaiki**: port proksi 3129 hanya `notifapi.com`. Daftar `app`, `worker`, `backup` tidak berubah, jadi **Uji internal** (proses web) butuh `EGRESS_HOSTS_TAMBAHAN=notifapi.com`. Pemisahan per port bukan isolasi antar kontainer. |
| R-79 | Worker utama ikut menjalankan pekerjaan WooWa (`workers/index.ts:12`): dua pengirim dengan jeda dan pemutus terpisah. | Medium | **Diperbaiki**: dengan adaptor nyata hanya `worker-woowa` yang mengirim dan merekap harian. |
| R-80 | "Batalkan sisa pekerjaan" alur dan "Arsipkan" tema tidak memblokir pesan yang sudah antre (`pipelines.ts:492`, `product-map.ts:413`). | Medium | **Diperbaiki**. |

Terbukti sesuai harapan (kode dan tes): demo/test selalu perekam walau flag menyala; saklar dan uji kirim hanya pemilik (`settings.write` + MFA 10 menit) dan teraudit; setujui, jadwalkan, lanjutkan, buka kembali hanya pemilik + MFA; CS dan pengamat tidak bisa menyalakan alur atau menyetujui broadcast; jam kirim, jam tenang, kuota dan frekuensi ditegakkan di server; timeout = `unknown` tanpa kirim ulang buta; kunci tujuan + klaim mencegah dua worker mengirim ganda; token webhook waktu-konstan, body dibatasi 64 KB, SQL berparameter; `apiKey` payload tersamar; ack hanya menaikkan status pesan toko `WOOWA_WEBHOOK_STORE`; kunci tidak masuk log, respons atau audit.

Tes: `woowa-audit-kirim.test.ts` (unit dan integrasi), `woowa-siap-kirim.test.ts` "R-80", `deploy-compose.test.ts`, ops `produksi.test.ts`.

**Putusan: LAYAK DENGAN SYARAT** untuk uji internal 4a ([catatan/woowa-uji-4a.md](catatan/woowa-uji-4a.md)), ke nomor tim saja.

Syarat uji internal:

1. Produksi memuat branch ini (R-67 sampai R-80).
2. Izin tertulis pemilik; risiko nomor utama diblokir WhatsApp diterima.
3. Semua saklar alur tetap mati; antrean non-simulasi kosong (kueri di runbook).
4. Bila batas-egress terpasang: `EGRESS_HOSTS_TAMBAHAN=notifapi.com` selama uji.

Syarat tambahan sebelum kirim ke pelanggan (saklar alur atau broadcast Produksi):

1. Uji 4a membuktikan bentuk respons kirim, ack, dan **nomor pengirim pada STOP dari kontak yang tersimpan** (R-70). Bila nomor tidak ada, setiap STOP semacam itu menghentikan semua kirim.
2. `WOOWA_LINK_HOSTS` diisi domain milik sendiri.
3. R-73 sampai R-76 diputuskan pemilik.

## 4. Syarat keamanan untuk paket staging (checklist untuk `deploy/`)

- [x] Peran PostgreSQL: migrasi dan aplikasi dipisah; aplikasi bukan superuser; `ng_purge_runner` hanya ke peran worker; tidak ada `TRUNCATE` (bagian 3k, di berkas compose; periksa di server sesudah naik).
- [ ] Proksi: TLS, meneruskan `Host`, menimpa `X-Forwarded-For`, SSE tanpa buffering, batas ukuran isi dan laju.
- [ ] `APP_MODE=test` untuk staging; `SESSION_SECRET`, `MFA_ENCRYPTION_KEY`, `IDENTITY_KEY` acak (`openssl rand`), berbeda dari produksi dan tidak di Git.
- [ ] Cookie sesi: di staging `test` cookie `Secure` mengikuti `NODE_ENV=production`; pastikan TLS aktif sebelum login nyata.
- [ ] Uji header di proksi nyata (`curl -I`): CSP, `X-Frame-Options`, HSTS dari proksi.
- [ ] `npm audit --omit=dev` bersih pada commit yang dipasang.

## 4a. Header keamanan: satu sumber per header (hasil merge dengan `deploy/`)

Diperiksa setelah `deploy/` (Agen L) digabung. Sumber tiap header:

| Header | Sumber | Catatan |
|---|---|---|
| CSP bernonce (halaman, 404, API), X-Frame-Options, X-Content-Type-Options, Referrer-Policy, Permissions-Policy, COOP, CORP | **Aplikasi saja** (`src/proxy.ts`, `next.config.ts`) | Proksi tidak menambah satu pun. CSP berubah per permintaan (nonce): proksi dilarang menambah atau menimpanya. |
| Strict-Transport-Security | **Proksi saja** (nginx dan Caddy di `deploy/`, nilai `max-age=31536000`) | Aplikasi tetap mengirimnya di `APP_MODE=live`, tetapi proksi membuangnya: `proxy_hide_header Strict-Transport-Security;` di server 443 nginx, `header_down -Strict-Transport-Security` di setiap `reverse_proxy` Caddy. |

Batas ukuran isi di proksi: 512k, kecuali `/api/v1/ads/imports` dan `/api/v1/ads/reconciliations` (CSV sampai 1 MB) yang 2m. Impor tag (maks 200 KB) muat di 512k.

HSTS ganda sudah dihapus. Diuji lokal dengan upstream tiruan yang mengirim HSTS sendiri (`nginx:stable`, `caddy:2`): satu header di halaman, SSE dan webhook; tanpa direktif buang jadi dua. `deploy/latihan/bukti-proksi.sh port` menghitung header HSTS (harus 1, selain itu keluar gagal). Belum diulang di VPS. Alasan proksi jadi sumber: staging berjalan `APP_MODE=test` sehingga aplikasi tidak mengirim HSTS sama sekali.

Build standalone (`NG_STANDALONE=1 npm run build`, dijalankan lewat `node .next/standalone/server.js`, `APP_MODE=demo`) diverifikasi: `/masuk` memuat CSP bernonce (nonce berbeda tiap permintaan) dan semua header di atas; 404 memuat CSP bernonce; API memuat `default-src 'none'`; POST lintas origin ke `/api/v1/session` dibalas 403. Header memang berasal dari `proxy.ts` dan `next.config.ts` yang ikut dalam bundel standalone.

Peran database di staging: `docker-compose.staging.yml` memakai tiga peran non-superuser (bagian 3k); superuser hanya di layanan `db` dan `roles`. Staging yang sudah jalan baru memakainya setelah dinaikkan ulang.

## 5. Cara memverifikasi ulang

```
cd app
npx vitest run tests/unit/keamanan.test.ts tests/unit/env.test.ts
export DATABASE_URL=$(cat .pgdata/database-url)
npx vitest run --config vitest.integration.config.mts tests/integration/retensi-pelindung.test.ts tests/integration/retensi-pg.test.ts tests/integration/auth-sesi.test.ts tests/integration/otorisasi-rute.test.ts
npx next build && npx playwright test tests/e2e/seguranca.spec.ts   # butuh Chromium (di cloud: executablePath /opt/pw-browsers/chromium)
npm audit --omit=dev
```

## 6. Gerbang sebelum konektor nyata aktif

Cek ulang pada commit yang dipasang. Jangan nyalakan konektor bila ada butir yang belum terpenuhi. Untuk produksi, urutan perintah dan hasil yang diharapkan ada di `deploy/README-produksi.md` bagian 9 (bagian 3l di atas).

**Semua konektor**
- [ ] Bagian 4 terpenuhi, terutama peran database terpisah dan aplikasi bukan superuser (R-01). Kode dan compose staging siap (bagian 3k); centang setelah `select rolname, rolsuper from pg_roles` dan `pg_stat_activity` di server membuktikannya.
- [ ] Proksi membatasi ukuran isi dan laju, termasuk di `/api/webhooks/` (aplikasi tidak membatasi laju webhook). Impor CSV dan API terautentikasi punya batas laju di aplikasi; ukuran isi tetap di proksi (R-06).
- [ ] Rahasia hanya lewat `secret_ref` (`env:` atau berkas rahasia), berbeda antara staging dan produksi, tidak pernah masuk log, Git atau jawaban API. Periksa log sesudah uji pertama.
- [ ] `npm audit --omit=dev`, unit, integrasi dan e2e lulus.
- [ ] Uji penetrasi eksternal terjadwal (belum pernah dilakukan).
- [x] R-40: penguncian login dan MFA tahan permintaan serentak (satu proses web). Ulangi bila web dijalankan lebih dari satu replika.

**Scalev webhook**
- [ ] Skema tanda tangan cocok dengan satu event nyata (header, algoritma, encoding); tanda tangan salah dibalas 401.
- [ ] Rahasia webhook minimal 16 karakter; tepat satu koneksi Scalev mode live.
- [ ] Kirim ulang event yang sama: balasan `duplikat`, angka order tidak berubah. Periksa juga replay sesudah masa simpan inbox lewat.
- [ ] Pantau karantina (dibatasi 500 per jam per koneksi).
- [ ] Sebelum toko kedua: buktikan kunci API satu toko tidak mengembalikan order toko lain (R-44).

**Meta**
- [ ] Token hanya baca (`ads_read`), lewat `secret_ref`, punya tanggal kedaluwarsa yang dipantau.
- [ ] Galat API tidak mencatat URL atau header yang memuat token.
- [ ] Tidak ada jalur tulis ke akun iklan.
- [ ] Status 23 Des (Agen AH): klien Meta di kode hanya GET dan pesan galatnya tidak memuat URL atau token; belum diperiksa pada log server nyata. `META_PURCHASE_VALUE_VALIDATED` tetap mati sampai angka dicocokkan dengan Ads Manager.

**WooWa (nyata, lewat `agen/woowa-adaptor`)**
- [x] R-27 diperbaiki dan diuji (bagian 3c, `f38072a`).
- [ ] **Pesan `unknown` bisa diselesaikan.** Putusan pemilik dan "biarkan tidak pasti" tersedia sejak `c0b236b` (bagian 3d); centang sesudah dicoba sekali di server.
- [x] R-29 diperbaiki: hapus data mengosongkan catatan putusan (`c0b236b`).
- [x] R-30 diperbaiki: saklar yang dimatikan juga berlaku untuk pesan yang antre ulang (`c0b236b`).
- [ ] Nomor uji internal disiapkan: nomor tim yang tidak ada di daftar kontak (kontak ditolak sejak `6f2a4e6`).
- [ ] Peran basis data aplikasi web memakai `statement_timeout`: dipasang migrasi 1160 (30 dtk web, 5 mnt worker). Centang setelah `show statement_timeout` di server sesuai. Sejak `a0918e6` antrean pemuatan dilepas sesudah 30 dtk, jadi kueri yang menggantung kini juga diputus di database.
- [ ] Prosedur Buka kembali dipahami pemilik (R-35): layar meminta pilihan bila ada antrean nyata lama; bawaannya tidak mengirim.
- [x] R-33: hapus data mengosongkan ID pesan penyedia apa pun bentuknya.
- [ ] R-36: templat nginx terbaru terpasang di server (batas woowa 100/dtk burst 200). Kirim ulang WooWa saat 503 tetap belum diketahui.
- [ ] **Respons WooWa nyata untuk kunci salah direkam.** Bila jawabannya 200 berisi teks galat, pemutus kunci tidak bekerja: tiap kiriman jadi `unknown`, hanya jeda 15 menit sesudah 3 beruntun.
- [ ] `WOOWA_WEBHOOK_STORE` berisi kode toko yang benar (kosong: balasan diabaikan dengan peringatan; salah ketik: diabaikan tanpa peringatan). Kunci kirim WooWa masih global: sebelum toko kedua mengirim, ikat kunci ke toko (R-24).
- [ ] Payload webhook nyata dari nomor internal: field pengirim benar (bukan nomor perangkat), format JSON, `id`/`msg_id` berbeda tiap pesan, pesan keluar sendiri bertanda `from_me`.
- [ ] Token webhook tidak tercatat di access log **dan** error log proksi (R-22). Cek di server nyata sesudah uji pertama: `grep -c <token> /var/log/nginx/*.log` harus 0.
- [ ] Contoh galat nyata (401, 403, 404, 429) diketahui: status mana yang soal akun dan mana yang soal satu nomor (R-28).
- [ ] Webhook tanpa tanda tangan: token acak panjang di path, bisa dirotasi, tidak tercatat di log proksi; isi divalidasi ketat, ukuran dan laju dibatasi, hanya nomor kontak yang dikenal.
- [ ] Field `key` di body JSON tidak pernah dicatat (permintaan maupun respons galat).
- [ ] Balasan STOP mencabut izin dan memblokir nomor, bukan hanya dicatat sebagai balasan. Uji dengan nomor internal.
- [ ] Kirim ulang webhook yang sama tidak memicu alur atau tugas dua kali.
- [ ] `woowa_inbound` (hanya bentuk payload, tanpa nomor atau isi) masuk retensi setelah adaptor digabung.
- [ ] Batas frekuensi, jam kirim, opt-out dan tombol henti diuji lagi pada jalur kirim nyata; di luar mode live transport tetap perekam.
- [ ] Pemilik menerima risiko nomor diblokir WhatsApp (otomasi tidak resmi).

## Fase 4a: WooWa baca saja di produksi (25 Des 2026, branch `agen/woowa-baca`)

Webhook masuk menyala, pengiriman mati (`WOOWA_SEND_ENABLED=false`, tanpa `WOOWA_API_KEY`). Diperiksa dari kode dan tes lokal, belum di server atau dengan WooWa nyata.

- Satu-satunya pembuat adaptor nyata adalah `selectTransport`; selama kirim mati ia memberi perekam, apa pun isi token, kunci atau `CONNECTORS_ENABLED`. Dijaga tes (`woowa-no-network`, `live-mati-pg`). Uji kirim, saklar, persetujuan broadcast produksi ditolak `SEND_DISABLED`; worker dan Buka kembali hanya sampai ke perekam.
- `maskShape` kini juga menyamarkan kunci JSON yang memuat nomor, spasi atau karakter di luar nama field. Kunci satu kata berupa nama orang tetap lolos.
- `cek-produksi.sh` menilai mode WooWa dari `env.production` dan kontainer berjalan; kirim tanpa `WOOWA_KIRIM_DIIZINKAN=ya` atau kunci terisi = GAGAL.
- Risiko diterima: R-23 (token bocor = STOP palsu). Balasan pelanggan tidak cocok ke kontak karena order Scalev tidak menyimpan nomor telepon.

## Nomor HP pelanggan dari order Scalev (25 Des 2026, branch `agen/nomor-pelanggan`, keputusan MZ)

Data pribadi baru yang disimpan: nomor HP pembeli, sebagai identitas `phone` (HMAC `IDENTITY_KEY` untuk pencarian, AES-256-GCM untuk nilai). Diperiksa dengan tes lokal (`scalev-nomor-pg.test.ts`), belum dengan payload atau server nyata. Menggantikan catatan fase 4a di atas bahwa order Scalev tidak menyimpan nomor.

- Identitas tanpa `verified_at`: cukup untuk mencocokkan balasan dan STOP, tidak dipakai kirim (ERD 9). Menyalakan kirim ke nomor ini butuh keputusan terpisah.
- Nomor tidak masuk log, audit, revisi live/SSE, antrean, respons API atau ringkasan backfill. Detail kontak hanya menampilkan jenis "Nomor telepon" dan status belum terverifikasi.
- Hapus data pelanggan mengosongkan nilai dan mengacak hash; order lama yang diterapkan lagi tidak menghidupkannya (kontak sudah tanpa ID pelanggan). Order **baru** dari pelanggan yang sama membuat kontak baru beserta nomornya.
- Retensi "nomor tanpa order, pesan atau izin baru" (usulan 730 hari) berlaku. Nomor yang sudah dikosongkan hanya terisi lagi oleh order baru, bukan backfill atau tarik ulang order lama.
- Payload webhook mentah (`event_inbox`) sudah lebih dulu memuat nomor polos sampai disamarkan retensi (30 hari) atau hapus data. Tidak berubah.

| Risiko diterima pemilik | Tingkat |
|---|---|
| R-64: database dan backup kini memuat nomor seluruh pembeli (terenkripsi). `IDENTITY_KEY` bocor bersama backup = nomor terbaca. | Sedang |
| R-65: nomor diketik pembeli, tidak diverifikasi. Nomor salah, pinjaman atau nomor CS yang dipakai banyak order: satu balasan membuat tugas di semua kontak itu dan satu STOP mencabut izin semuanya. | Rendah |
| R-66: bila `customer` tidak membawa nomor, dipakai nomor alamat tujuan yang bisa milik penerima. | Rendah |
