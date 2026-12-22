# Agen U: tinjauan keamanan kedua (R-10)

Branch `agen/keamanan-2`, dasar `main-g5fjx8` @ ca233e6. Tanggal 22 Des 2026. Tinjauan kode dan tes lokal, bukan uji penetrasi.

## 1. Cakupan

- 75 berkas rute (`app/src/app/api/**/route.ts`): 73 di `/api/v1` (91 pasangan metode+rute) dan 2 webhook. Tidak ada server action. Halaman `(app)` hanya meneruskan izin ke komponen; data lewat API.
- SQL: semua pemanggilan `query`/`rows`/`maybeOne` di `src`, `workers`, `scripts` (647), disaring dengan pindaian AST lalu dibaca manual.

## 2. SQL dinamis: tidak ada temuan [Keyakinan tinggi: pindaian AST + baca manual]

| Pola | Contoh | Status |
|---|---|---|
| Potongan SQL konstan disisipkan ke template | `WIB`, `STORE_SCOPE`, `EXPENSE_SELECT`, `NATURAL(col)`, `FIRST(konstanta)` | aman: tidak berasal dari input |
| Placeholder dibangun `$${args.length}` | filter kontak, tugas, ekspor | aman: nilai lewat parameter |
| Daftar kolom `UPDATE ... SET` | patch tugas, `updateBroadcast` (peta `BC_COLS`), `cancelQueued` | aman: kolom dari daftar tetap di server |
| `LIKE`/`ILIKE` dari input | cari kontak, hapus data subjek | aman: `likeEscape` + `escape` |
| Literal `'${kind}:'` di runtime alur | hanya `order.paid`/`access.granted` | aman: nilai enum internal |
| Identifier database di `scripts/lib/admin.ts` | `create database` | aman: `assertName` (regex) |
| `ORDER BY`/arah/kolom atau `IN (...)` dari input | tidak ditemukan | - |

## 3. Temuan otorisasi

| ID | Tingkat | Temuan | Status |
|---|---|---|---|
| T-1 | Sedang | `GET /pipelines/[id]/monitor?step=` tidak menyaring peserta menurut PIC. Akun PIC (scope `assigned`) melihat nama, `contact_id` dan tahap semua peserta alur. Dibuktikan: akun PIC dengan 0 kontak menerima nama lengkap "Nadia Ramadhan". | **Belum diperbaiki** (area Agen T: `server/crm/pipelines.ts` `monitorPipeline`) |
| T-2 | Rendah | `GET /crm/options`, `validate` dan `simulate` alur tidak memanggil `requireContactScope`: akun terbatas produk dengan `pipelines.read` menerima daftar produk seluruh toko dan nama pengguna. | **Belum diperbaiki** (area Agen T) |
| T-3 | Rendah | Pesan `FUNDS` eksperimen memuat sisa dana tes seluruh toko ke akun terbatas produk tanpa `ads.read`, walau `funds` disembunyikan. `held.conclude_pass` juga membocorkan status bukti minimum. | **Diperbaiki** (`server/produk/experiments.ts`) + tes regresi |
| T-4 | Rendah | Kebijakan retensi, jalankan retensi (semua toko) dan konfigurasi peringatan bersifat global, tetapi hanya butuh peran pemilik di toko sesi. Pemilik satu toko bisa mengubah atau menghapus lintas toko. | Keputusan pemilik produk. Saran: wajibkan pemilik di semua toko sebelum ada pemilik kedua |

Saran perbaikan T-1 untuk Agen T: ambil `assignedOnly` dari `requireContactScope(ctx)`, lalu tambah `and c.owner_id = <ctx.user.id>` pada kueri peserta bila `assignedOnly`. Tambah kasus PIC di `otorisasi-rute.test.ts`.

Batas perbaikan T-3: angkanya tidak lagi dikirim, tetapi akun yang boleh membuat eksperimen masih bisa memperkirakan sisa dana dengan mencoba pagu yang berbeda. Itu melekat pada aturan pagu (Rendah).

Tidak ditemukan akses lintas toko: semua rute ber-ID menolak ID toko demo dari pemilik toko B (404) tanpa mengubah baris.

## 4. Tes baru

`app/tests/integration/otorisasi-rute.test.ts`:
- inventaris: rute atau metode baru di `/api/v1` menggagalkan tes sampai izinnya ditulis;
- tanpa sesi 401; tujuh akun (lima peran, terbatas produk, PIC) 403 di luar izin; `?store_id=` toko lain 403;
- pemilik toko B memakai ID toko demo: 404, sidik jari baris tidak berubah;
- PIC dan terbatas produk; regresi T-3.

Tidak diuji di berkas ini: monitor alur untuk PIC (T-1, gagal sampai diperbaiki) dan dua webhook (publik, HMAC; diuji di tes webhook yang ada). Penolakan 403 diuji di lapisan izin, jadi tidak membuktikan penyaringan isi respons untuk akun yang berizin.

## 5. Hasil uji (22 Des 2026)

| Pemeriksaan | Hasil | Basis |
|---|---|---|
| lint, typecheck, build | lulus | - |
| unit | 734 lulus | 734 |
| integrasi | 369 lulus | 352 (+17 baru) |
| e2e demo | 161 lulus, 7 dilewati | sama |
| e2e P4 | 10 lulus | sama |

Skill `security-review` atas diff cabang ini (dikerjakan tanpa sub-agen): tidak ada temuan Tinggi atau Sedang yang baru.

## 6. Inventaris rute

CSRF: "ya" = `src/proxy.ts` menolak mutasi lintas asal (Origin/Sec-Fetch-Site). Tes rute memanggil handler langsung, jadi proxy diuji terpisah. Toko: setiap rute berizin juga menolak `?store_id`/`x-store-id` yang tidak cocok dengan sesi.

| Metode rute (`/api/v1`) | Izin | Cakupan | CSRF | Rate limit |
|---|---|---|---|---|
| GET `ads/imports` | ads.read | akun iklan yang tertaut ke toko sesi | - | tidak (R-06) |
| POST `ads/imports` | decisions.write | akun iklan yang tertaut ke toko sesi | ya | tidak (R-06) |
| POST `ads/imports/[id]/approve` | settings.write | akun iklan yang tertaut ke toko sesi | ya | tidak (R-06) |
| GET `ads/insights` | ads.read | akun iklan yang tertaut ke toko sesi | - | tidak (R-06) |
| GET `ads/insights/[id]` | ads.read | akun iklan yang tertaut ke toko sesi | - | tidak (R-06) |
| GET `ads/reconciliations` | ads.read | akun iklan yang tertaut ke toko sesi | - | tidak (R-06) |
| POST `ads/reconciliations` | ads.reconcile | akun iklan yang tertaut ke toko sesi | ya | tidak (R-06) |
| POST `ads/reconciliations/[id]/review` | ads.reconcile.review | akun iklan yang tertaut ke toko sesi | ya | tidak (R-06) |
| GET `ads/rules` | ads.read | akun iklan yang tertaut ke toko sesi | - | tidak (R-06) |
| POST `ads/rules` | settings.write | akun iklan yang tertaut ke toko sesi | ya | tidak (R-06) |
| GET `ads/suggestions` | ads.read | akun iklan yang tertaut ke toko sesi | - | tidak (R-06) |
| GET `alerts` | settings.read | toko sesi | - | tidak (R-06) |
| PUT `alerts/config` | settings.write | konfigurasi global (T-4) | ya | tidak (R-06) |
| POST `alerts/evaluate` | settings.write | konfigurasi global (T-4) | ya | tidak (R-06) |
| GET `auth/mfa` | sesi | akun sendiri | - | tidak (R-06) |
| POST `auth/mfa/confirm` | sesi | akun sendiri | ya | ya, per pengguna |
| POST `auth/mfa/enroll` | sesi | akun sendiri | ya | tidak (R-06) |
| POST `auth/mfa/verify` | sesi | akun sendiri | ya | ya, per pengguna |
| POST `auth/sessions` | sesi | akun sendiri; akun lain butuh access.manage dan target punya akses ke toko sesi | ya | tidak (R-06) |
| GET `broadcasts` | broadcasts.read | toko sesi; izin dicabut dari akun terbatas | - | tidak (R-06) |
| POST `broadcasts` | broadcasts.write | toko sesi; izin dicabut dari akun terbatas | ya | tidak (R-06) |
| GET `broadcasts/[id]` | broadcasts.read | toko sesi; izin dicabut dari akun terbatas | - | tidak (R-06) |
| PATCH `broadcasts/[id]` | broadcasts.write | toko sesi; izin dicabut dari akun terbatas | ya | tidak (R-06) |
| POST `broadcasts/[id]/[action]` | preview=broadcasts.write, approve=broadcasts.approve, schedule=broadcasts.approve, pause=broadcasts.control, resume=broadcasts.approve, cancel=broadcasts.control | toko sesi; izin dicabut dari akun terbatas | ya | tidak (R-06) |
| GET `broadcasts/[id]/messages` | broadcasts.read | toko sesi; izin dicabut dari akun terbatas | - | tidak (R-06) |
| GET `broadcasts/options` | broadcasts.read | toko sesi; izin dicabut dari akun terbatas | - | tidak (R-06) |
| GET `contacts` | contacts.read | toko sesi + PIC; terbatas produk 403 | - | tidak (R-06) |
| GET `contacts/[id]` | contacts.read | toko sesi + PIC; terbatas produk 403 | - | tidak (R-06) |
| POST `contacts/[id]/opt-out` | crm.write | toko sesi + PIC; terbatas produk 403 | ya | tidak (R-06) |
| POST `contacts/[id]/tags` | crm.write | toko sesi + PIC; terbatas produk 403 | ya | tidak (R-06) |
| DELETE `contacts/[id]/tags` | crm.write | toko sesi + PIC; terbatas produk 403 | ya | tidak (R-06) |
| GET `crm/options` | pipelines.read | toko sesi; produk tidak disaring (T-2) | - | tidak (R-06) |
| POST `deals/[id]/stage` | crm.write | toko sesi + PIC; terbatas produk 403 | ya | tidak (R-06) |
| POST `decisions` | decisions.write | dataset toko sesi, disaring produk/PIC | ya | tidak (R-06) |
| POST `demo/crm` | demo.control | mode demo/test saja; reset 404 di luar demo | ya | tidak (R-06) |
| POST `demo/meta-stale` | demo.control | mode demo/test saja; reset 404 di luar demo | ya | tidak (R-06) |
| POST `demo/produk-reset` | tidak-ada | mode demo/test saja; reset 404 di luar demo | ya | tidak (R-06) |
| POST `demo/rekonsiliasi-reset` | tidak-ada | mode demo/test saja; reset 404 di luar demo | ya | tidak (R-06) |
| POST `demo/woowa` | demo.control | mode demo/test saja; reset 404 di luar demo | ya | tidak (R-06) |
| GET `events` | overview.read | dataset toko sesi, disaring produk/PIC | - | tidak (R-06) |
| GET `experiments` | experiments.read | toko sesi + produk dalam cakupan | - | tidak (R-06) |
| POST `experiments` | experiments.write | toko sesi + produk dalam cakupan | ya | tidak (R-06) |
| GET `experiments/[id]` | experiments.read | toko sesi + produk dalam cakupan | - | tidak (R-06) |
| PATCH `experiments/[id]` | experiments.write | toko sesi + produk dalam cakupan | ya | tidak (R-06) |
| POST `experiments/[id]/[action]` | experiments.write | toko sesi + produk dalam cakupan | ya | tidak (R-06) |
| POST `experiments/export` | export.create | toko sesi + produk dalam cakupan | ya | tidak (R-06) |
| POST `exports` | export.create | dataset toko sesi, disaring produk/PIC | ya | tidak (R-06) |
| GET `finance` | finance.read | toko sesi; izin dicabut dari akun terbatas | - | tidak (R-06) |
| GET `finance/costs` | finance.read | toko sesi; izin dicabut dari akun terbatas | - | tidak (R-06) |
| POST `finance/costs` | finance.write | toko sesi; izin dicabut dari akun terbatas | ya | tidak (R-06) |
| GET `finance/expenses` | finance.read | toko sesi; izin dicabut dari akun terbatas | - | tidak (R-06) |
| POST `finance/expenses` | finance.write | toko sesi; izin dicabut dari akun terbatas | ya | tidak (R-06) |
| POST `finance/expenses/[id]/void` | finance.write | toko sesi; izin dicabut dari akun terbatas | ya | tidak (R-06) |
| GET `finance/funds` | finance.read | toko sesi; izin dicabut dari akun terbatas | - | tidak (R-06) |
| POST `finance/payouts/[id]/reconcile` | finance.write | toko sesi; izin dicabut dari akun terbatas | ya | tidak (R-06) |
| GET `integrations` | overview.read | dataset toko sesi, disaring produk/PIC | - | tidak (R-06) |
| GET `me` | sesi | akun sendiri | - | tidak (R-06) |
| GET `orders` | orders.read | dataset toko sesi, disaring produk/PIC | - | tidak (R-06) |
| GET `orders/[id]` | orders.read | dataset toko sesi, disaring produk/PIC | - | tidak (R-06) |
| GET `overview` | overview.read | dataset toko sesi, disaring produk/PIC | - | tidak (R-06) |
| GET `pipelines` | pipelines.read | toko sesi | - | tidak (R-06) |
| POST `pipelines` | pipelines.edit | toko sesi | ya | tidak (R-06) |
| GET `pipelines/[id]` | pipelines.read | toko sesi | - | tidak (R-06) |
| PATCH `pipelines/[id]` | pipelines.edit | toko sesi | ya | tidak (R-06) |
| POST `pipelines/[id]/[action]` | validate=pipelines.read, simulate=pipelines.read, new-draft=pipelines.edit, activate=pipelines.activate, pause=pipelines.activate, resume=pipelines.activate, cancel=pipelines.activate, rollback=pipelines.activate | toko sesi | ya | tidak (R-06) |
| PUT `pipelines/[id]/draft` | pipelines.edit | toko sesi | ya | tidak (R-06) |
| GET `pipelines/[id]/monitor` | pipelines.read | toko sesi; PIC TIDAK disaring (T-1) | - | tidak (R-06) |
| GET `privacy/requests` | settings.read | toko sesi | - | tidak (R-06) |
| POST `privacy/requests` | privacy.manage | toko sesi | ya | tidak (R-06) |
| GET `privacy/retention` | settings.read | kebijakan global (T-4) | - | tidak (R-06) |
| PUT `privacy/retention` | privacy.manage | kebijakan global (T-4) | ya | tidak (R-06) |
| POST `privacy/retention/run` | privacy.manage | kebijakan global (T-4) | ya | tidak (R-06) |
| GET `products` | products.read | toko sesi + produk dalam cakupan | - | tidak (R-06) |
| GET `products/[id]` | products.read | toko sesi + produk dalam cakupan | - | tidak (R-06) |
| PATCH `products/[id]` | products.write | toko sesi + produk dalam cakupan | ya | tidak (R-06) |
| POST `products/export` | export.create | toko sesi + produk dalam cakupan | ya | tidak (R-06) |
| GET `products/unmapped` | products.read | toko sesi + produk dalam cakupan | - | tidak (R-06) |
| POST `session` | publik | publik (masuk/keluar) | ya | ya, per login dan IP (test/live) |
| DELETE `session` | publik | publik (masuk/keluar) | ya | tidak (R-06) |
| POST `session/store` | sesi | hanya toko yang di-grant | ya | tidak (R-06) |
| GET `targets` | targets.read | toko sesi; izin dicabut dari akun terbatas | - | tidak (R-06) |
| POST `targets` | targets.write | toko sesi; izin dicabut dari akun terbatas | ya | tidak (R-06) |
| PUT `targets/[id]` | targets.write | toko sesi; izin dicabut dari akun terbatas | ya | tidak (R-06) |
| GET `tasks` | contacts.read | toko sesi + PIC; terbatas produk 403 | - | tidak (R-06) |
| POST `tasks` | crm.write | toko sesi + PIC; terbatas produk 403 | ya | tidak (R-06) |
| PATCH `tasks/[id]` | crm.write | toko sesi + PIC; terbatas produk 403 | ya | tidak (R-06) |
| POST `tasks/bulk` | crm.write | toko sesi + PIC; terbatas produk 403 | ya | tidak (R-06) |
| POST `woowa/emergency-stop` | broadcasts.control | toko sesi; izin dicabut dari akun terbatas | ya | tidak (R-06) |
| POST `woowa/messages/[id]/check` | broadcasts.control | toko sesi; izin dicabut dari akun terbatas | ya | tidak (R-06) |
| POST `woowa/recover` | broadcasts.approve | toko sesi; izin dicabut dari akun terbatas | ya | tidak (R-06) |
| GET `woowa/status` | broadcasts.read | toko sesi; izin dicabut dari akun terbatas | - | tidak (R-06) |
| GET `/api/webhooks/orderscalev` | publik (balasan status) | - | - | tidak |
| POST `/api/webhooks/orderscalev` | publik, tanda tangan HMAC, JSON, batas ukuran; demo 404 | satu koneksi Scalev live | tidak berlaku (HMAC) | batas karantina per jam |
| POST `/api/webhooks/scalev/[connection]` | publik, tanda tangan HMAC, JSON, batas ukuran; demo 404 | koneksi dari UUID | tidak berlaku (HMAC) | batas karantina per jam |
