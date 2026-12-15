# NgajiGaes Dashboard (app)

Aplikasi web internal NgajiGaes. Tahap saat ini: **P0** (fondasi, shell, sesi demo). Seluruh data masih **simulasi**; tidak ada panggilan ke Scalev, Meta atau WooWa.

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
npm run dev                  # http://localhost:3100
```

Skrip: `dev`, `build`, `start` (port 3100), `lint`, `typecheck`, `test` (vitest, `tests/unit`), `test:e2e` (Playwright, `tests/e2e`, menjalankan `npm run start`, jadi `npm run build` dulu).

Masuk dari `/masuk` dengan tombol **Masuk ke simulasi** (Pemilik) atau peran lain untuk uji (Marketing, CS, Keuangan, Pengamat).

## Env

| Nama | Keterangan |
|---|---|
| `APP_MODE` | `demo` (default saat dev), `test`, `live`. Saat `NODE_ENV=production` wajib diisi eksplisit |
| `SESSION_SECRET` | Min 32 karakter. Boleh kosong di demo/test: dipakai secret acak per proses (sesi hilang saat server restart, dan tidak sama antarproses). **Tidak boleh kosong di live** |
| `DATABASE_URL` | Wajib di live; belum dipakai di P0 |
| `WOOWA_SEND_ENABLED`, `CONNECTORS_ENABLED` | Dipaksa `false` di demo/test walau diisi `true` |

`src/server/env.ts` memvalidasi dengan zod. Mode `live` tanpa konfigurasi wajib melempar error saat startup (`src/instrumentation.ts`), tidak jatuh ke demo. `live` juga belum punya repository: `createLiveRepository()` melempar "Konektor live belum dikonfigurasi". Endpoint `POST /api/v1/session` mengembalikan 404 di live.

## Struktur

```text
src/app/              rute: masuk/, (app)/<halaman>, api/v1/{me,session}; globals.css (token, font, badge)
src/components/       shell/ (AppShell, nav, pencarian ⌘K), PageHeader, StagePlaceholder (CSS Modules)
src/domain/           format (id-ID, WIB), clock, permissions, redirect (safeNext)
src/server/           env, session (iron-session), auth (requireSession/requirePermission/json), me, repo/
src/server/repo/      types (Repository + tipe data mentah), demo (JSON statis), live (belum ada), index
src/demo/             demo.json (salinan prototype/data/demo.json) dan akun sintetis
src/types/api.ts      kontrak API /api/v1 bersama server dan UI
tests/unit, tests/e2e
public/               fonts (DM Sans, Fraunces) + lisensi OFL/Lucide, ngajigaes.svg, target.svg
```

## Keputusan arsitektur

- Layar hanya memakai API aplikasi. Data mentah (indeks numerik, seperti `demo.json`) hanya hidup di `src/server/repo`; API mengubahnya ke tipe aman di `src/types/api.ts` setelah cek izin.
- Uang: integer rupiah di domain, string di API. Tanggal bisnis WIB, jam demo tetap 15 Des 2026 23.59 WIB (`src/domain/clock.ts`).
- Sesi di cookie `ng_session` (httpOnly, sameSite lax, secure saat production). Izin dihitung dari peran di `src/domain/permissions.ts`; server memeriksa di setiap rute (`requirePermission`), 401 bila tanpa sesi dan 403 tanpa membocorkan data. Semua respons API `Cache-Control: private, no-store`.
- `src/proxy.ts` hanya meneruskan path asal agar redirect `/masuk?next=...` membawa tujuan; `safeNext` menolak URL eksternal.
- Dalam production, cookie `secure` hanya terkirim lewat HTTPS atau `http://localhost` (Chromium dan Firefox).

## Belum selesai / pekerjaan lanjutan

- Isi halaman ringkasan, iklan, data, pengaturan (P1), keuangan, target, produk (P3), kontak, pipeline (P5), broadcast (P6): sekarang `StagePlaceholder`.
- Lonceng notifikasi dinonaktifkan sampai panel notifikasi ada. Pencarian ⌘K baru mencari menu (produk dan ID order menyusul bersama API).
- Rate-limit `POST /api/v1/session` dan autentikasi nyata/MFA (P2).
- Kotak Integrasi membaca `getShellSources()` (`src/server/me.ts`); terapkan skenario Meta tertunda di sana.
