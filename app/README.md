# NgajiGaes Dashboard (app)

Aplikasi web internal NgajiGaes. Tahap saat ini: **P0–P1 selesai lokal** (ringkasan, penjelajah data, detail order, iklan, detail iklan + catat keputusan, target, pengaturan, skenario Meta tertunda). Seluruh data masih **simulasi**; tidak ada panggilan ke Scalev, Meta atau WooWa.

## Stack (versi terpasang)

| Paket | Versi | Catatan |
|---|---|---|
| next | 16.5.1 | App Router, Turbopack, `src/proxy.ts` (pengganti middleware) |
| react / react-dom | 19.3.1 | |
| typescript | 5.9.3 | Dipin ke 5.x. TypeScript 7 belum dipakai karena `eslint-config-next` 16.5 mensyaratkan `<6.1` |
| eslint | 9.39.x | `eslint-config-next` 16.5.1. ESLint 10 belum dipakai agar plugin Next tetap kompatibel |
| iron-session | 9.1.1 | Sesi cookie terenkripsi |
| zod | 4.6.7 | Validasi env dan input API |
| lucide-react | 1.92.0 | Ikon |
| vitest / @playwright/test | 5.1.2 / 1.66.0 | Unit dan e2e. Tanpa Tailwind; gaya memakai CSS global (token) + CSS Modules |

## Menjalankan

```sh
cd app
npm ci
cp .env.example .env.local   # isi SESSION_SECRET (min 32 karakter), mis. openssl rand -base64 32
npx playwright install chromium   # hanya untuk e2e
npm run dev                  # http://localhost:3100 (hanya 127.0.0.1)
```

Skrip: `dev`, `build`, `start` (port 3100), `lint`, `typecheck`, `test` (vitest, `tests/unit`), `test:integration`, `db:up|down|reset|migrate|seed:test`, `worker`, `test:e2e` (Playwright, `tests/e2e`, menjalankan `npm run start`, jadi `npm run build` dulu).

Masuk dari `/masuk` dengan tombol **Masuk ke simulasi** (Pemilik) atau peran lain untuk uji (Marketing, CS, Keuangan, Pengamat).

## Database uji (P2)

Cluster PostgreSQL sendiri, terpisah dari server lain di mesin (tidak menyentuh port 5432): data di `app/.pgdata` (diabaikan git), hanya `127.0.0.1:54329`, sandi acak di `.pgdata/db-password`.

```sh
npm run db:up            # initdb sekali, jalankan, buat ngajigaes_test dan ngajigaes_dev
npm run db:migrate       # migrasi berurutan (checksum; berkas lama tidak boleh diubah)
npm run db:seed:test     # dua toko, tujuh pengguna; sandi acak di .pgdata/seed-credentials.json
npm run test:integration # DB sementara per run (migrasi + seed), aman paralel
npm run db:down          # hentikan cluster
npm run db:reset         # kosongkan ngajigaes_test (lalu db:migrate + db:seed:test); `bash scripts/db-local.sh destroy` hapus cluster
APP_MODE=test npm run dev    # repository PostgreSQL (butuh db:up + migrate + seed). Masuk memakai toko store-demo
```

`bash scripts/db-local.sh url [nama_db]` mencetak DATABASE_URL; `createdb <nama>` membuat DB tambahan untuk sesi/agen lain. Skrip mencari `initdb`/`pg_ctl` lewat PATH, `pg_config --bindir`, `/usr/lib/postgresql/*/bin`, baru Homebrew.

**Linux / sesi cloud** (tanpa Homebrew): `sudo apt install postgresql postgresql-client` (biner di `/usr/lib/postgresql/<versi>/bin`, tidak perlu menjalankan layanan sistem), lalu perintah yang sama. Tidak bisa `initdb` sebagai root; skrip beralih ke pengguna `postgres` bila ada. Bila server uji sudah disediakan CI/cloud, set `DATABASE_URL` ke server itu (bukan localhost:5432): `npm run db:up` melewati initdb dan cukup `npm run db:migrate && npm run db:seed:test`. Pengguna PostgreSQL perlu hak `CREATEDB` untuk `test:integration`.

## Env

| Nama | Keterangan |
|---|---|
| `APP_MODE` | `demo` (default saat dev), `test`, `live`. Saat `NODE_ENV=production` wajib diisi eksplisit |
| `SESSION_SECRET` | Min 32 karakter. Boleh kosong di demo/test: dipakai secret acak per proses (sesi hilang saat server restart, dan tidak sama antarproses). **Tidak boleh kosong di live** |
| `DATABASE_URL` | Wajib di live. Dipakai mode `test` dan skrip DB. Kosong = baca `.pgdata/database-url` (cluster uji lokal). Mode `demo` tidak memakai PostgreSQL. Ditolak bila menunjuk localhost:5432 di luar live (kecuali `NG_ALLOW_LOCAL_5432=1`) |
| `WOOWA_SEND_ENABLED`, `CONNECTORS_ENABLED` | Dipaksa `false` di demo/test walau diisi `true` |

`src/server/env.ts` memvalidasi dengan zod. Mode `live` tanpa konfigurasi wajib melempar error saat startup (`src/instrumentation.ts`), tidak jatuh ke demo. `live` juga belum punya repository: `createLiveRepository()` melempar "Konektor live belum dikonfigurasi". Endpoint `POST /api/v1/session` mengembalikan 404 di live.

## Struktur

```text
src/app/              rute: masuk/, (app)/<halaman>, api/v1/* (overview, orders, ads/insights, targets, decisions, exports, integrations, demo/meta-stale); globals.css
src/features/         klien halaman: useApi, PeriodFilter, ExportButton, TargetDialog, BackLink, guard
src/components/ui/    komponen desain (galeri dev di /dev/komponen)
src/components/       shell/ (AppShell, nav, pencarian ⌘K), PageHeader, StagePlaceholder (CSS Modules)
src/domain/           format (id-ID, WIB), clock, permissions, redirect (safeNext)
src/server/           env, session (iron-session), auth (requireSession/requirePermission/json), me, repo/
src/server/repo/      types (Repository, storeId wajib), demo (JSON statis), postgres (mode test), live (belum ada), index
src/server/db/        pool, tx (withTx, rows), url (DATABASE_URL + pagar), password (scrypt), jobs, outbox
db/migrations/        migrasi SQL berurutan (0001-0099 fondasi P2)
scripts/              db-local.sh (cluster uji), migrate.ts, seed-test.ts, lib/
workers/              rangka worker (npm run worker)
src/demo/             demo.json (salinan prototype/data/demo.json) dan akun sintetis
src/types/api.ts      kontrak API /api/v1 bersama server dan UI
tests/unit, tests/integration (butuh PostgreSQL uji), tests/e2e
public/               fonts (DM Sans, Fraunces) + lisensi OFL/Lucide, ngajigaes.svg, target.svg
```

## Keputusan arsitektur

- Layar hanya memakai API aplikasi. Data mentah (indeks numerik, seperti `demo.json`) hanya hidup di `src/server/repo`; API mengubahnya ke tipe aman di `src/types/api.ts` setelah cek izin.
- Uang: integer rupiah di domain, string di API. Tanggal bisnis WIB, jam demo tetap 15 Des 2026 23.59 WIB (`src/domain/clock.ts`).
- Sesi di cookie `ng_session` (httpOnly, sameSite lax, secure saat production). Izin dihitung dari peran di `src/domain/permissions.ts`; server memeriksa di setiap rute (`requirePermission`), 401 bila tanpa sesi dan 403 tanpa membocorkan data. Semua respons API `Cache-Control: private, no-store`.
- `src/proxy.ts` hanya meneruskan path asal agar redirect `/masuk?next=...` membawa tujuan; `safeNext` menolak URL eksternal.
- Dalam production, cookie `secure` hanya terkirim lewat HTTPS atau `http://localhost` (Chromium dan Firefox).

## Belum selesai / pekerjaan lanjutan

- Keuangan, produk (P3), kontak, pipeline (P5), broadcast (P6) masih `StagePlaceholder`.
- Target, keputusan iklan dan skenario Meta tersimpan in-memory (hilang saat restart), juga di mode test; dipindah ke PostgreSQL di P3/P4 (lihat eksekusi/P2-DESAIN.md).
- Konektor Scalev/Meta/WooWa belum ada; semua sumber berlabel simulasi.
- P2: rate-limit `POST /api/v1/session`, autentikasi nyata/MFA, isolasi toko, SSE, pencarian order lewat body bukan query string.
- Lonceng notifikasi nonaktif; pencarian ⌘K baru mencari menu.
