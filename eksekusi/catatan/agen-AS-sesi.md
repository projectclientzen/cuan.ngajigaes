# Agen AS: sesi menganggur 3 jam

Keputusan pemilik 24 Des 2026: sesi login berakhir setelah 3 jam tanpa tindakan pengguna (sebelumnya 60 menit). Batas mutlak 12 jam sejak masuk tetap. Perilaku R-45 tetap: hanya tindakan pengguna yang memperpanjang.

- Kode: `SESSION_IDLE_SEC` di `app/src/server/auth-session.ts`.
- Bukti: assert 10800 dan 43200 di `app/tests/unit/auth-akses.test.ts`; perilaku di `auth-sesi.test.ts`, `otorisasi-rute.test.ts` (R-45) dan `p4-sesi-latar.spec.ts`.
- Dokumen disesuaikan: KEAMANAN.md (R-15, R-45, R-61), OPERASI.md (sandi sementara), agen-AI-sandi-sementara.md. PRD tidak diubah.
- Risiko diterima: sesi curian bisa dipakai sampai 3 jam menganggur (R-61). Pencabutan tetap lewat ganti sandi.
