# Agen AH · tinjauan keamanan keempat (delta `d915756..e109f48`)

Cabang `agen/keamanan-4` dari `main-g5fjx8` (`e109f48`). Tinjauan kode dan tes lokal. Tanpa jaringan penyedia, kunci nyata, deploy atau migrasi baru. Bukan uji penetrasi.

Temuan R-40 sampai R-46, status gerbang dan yang dinilai cukup: [KEAMANAN.md](../KEAMANAN.md) bagian 3h dan 6.

## Perubahan kode

- `server/auth-login.ts`: percobaan login antre per akun (R-40). Per proses web.
- `server/auth.ts`: `confirmMfaCode` memakai kunci advisory per pengguna (R-40).
- `server/meta/http-client.ts`, `domain/pixel-audit.ts`: batas 1e15 (R-41).
- `server/rate-limit.ts`: audit pixel masuk kelas impor (R-42).
- `app/api/v1/health/route.ts`: satu pemeriksaan untuk permintaan serentak (R-43).

Tiap perbaikan punya tes yang gagal sebelum diperbaiki.

## Belum diperiksa

- Infrastruktur VPS, proksi nyata, `docker compose` (tidak dijalankan), perilaku Scalev/Meta/WooWa nyata.
- Kebenaran angka gross profit, fee dan nilai pembelian terhadap data nyata (bukan lingkup keamanan).
- Rantai pasok di luar `npm audit`.

## Hasil uji

| Perintah | Hasil |
|---|---|
| lint, typecheck | bersih |
| `npm test` | 862 lulus |
| `test:integration` (basis data baru) | 492 lulus |
| build | lulus |
| e2e demo | 175 lulus, 7 dilewati |
| e2e P4 | 10 lulus |
| `npm audit --omit=dev` | 0 kerentanan |

E2E memakai konfigurasi Playwright sementara (Chromium `/opt/pw-browsers/chromium`, tanpa trace), tidak di-commit.
