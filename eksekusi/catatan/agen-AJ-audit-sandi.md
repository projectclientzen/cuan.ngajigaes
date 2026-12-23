# Agen AJ · audit serangan sandi sementara dan ganti sandi

Cabang `agen/sandi-sementara` (lanjutan `841789d`, `origin/main-g5fjx8` sudah digabung). Uji lokal, tanpa jaringan penyedia, kunci nyata atau deploy. Temuan bernomor: [KEAMANAN.md](../KEAMANAN.md) bagian 3j (R-48 sampai R-52). Tidak ada migrasi baru.

## Tabel serangan

Singkatan berkas: SS = `serangan-sandi.test.ts`, OR = `otorisasi-rute.test.ts`, AI = `sandi-sementara.test.ts`, E2E = `p4-sandi-sementara.spec.ts`.

| Dicoba | Hasil | Bukti |
|---|---|---|
| Lewati wajib-ganti di semua rute `/api/v1/**` (inventaris ATURAN, termasuk SSE, ekspor, unduhan) | Bertahan: 403 kecuali `auth/mfa*` dan `auth/password` | OR |
| `alerts?peek` dari sesi terbatas | Bertahan | OR |
| Halaman `(app)` diminta sebagai payload RSC, dengan dan tanpa pohon router yang melewati layout | Bertahan: tidak ada izin di payload; kontrol positif dengan sesi penuh memuat izin | E2E |
| Server action | Tidak ada di kode (`'use server'` nihil) | pencarian kode |
| Rute di luar `/api/v1` | Hanya webhook bertanda tangan atau bertoken, tidak memakai sesi | OR |
| Manifest dan `sw.js` | Berkas statis tanpa data | `pwa.spec.ts` |
| Entropi sandi sementara | Cukup: `randomInt`, 20 karakter dari 31 huruf (99 bit) | AI, tinjauan |
| Pakai ulang sesudah sekali masuk, serentak | Bertahan | AI |
| Pakai sesudah 24 jam atau sesudah diganti; sesi sementara lewat 24 jam | Bertahan | AI |
| Sesi lama hidup sesudah terbit atau ganti | Bertahan untuk sesi yang sudah ada | AI |
| Sesi lahir dari login sandi lama yang sedang berjalan saat terbit atau ganti | **Tembus** (R-49), diperbaiki | SS |
| Enumerasi login: jawaban ada/tidak ada, kedaluwarsa vs salah | Bertahan: status dan badan sama; "kedaluwarsa" dan "sudah dipakai" hanya untuk pemegang sandi yang benar | SS |
| Beda waktu login ada/tidak ada | Hash tiruan dipakai; tidak diukur dengan statistik | tinjauan |
| Tebakan serentak: sandi sementara, login tak ada, sandi lama, kode MFA | Bertahan: berhenti di 5 | SS, AI, `operator-tunggal-pg.test.ts` |
| Ganti sandi: origin lain, bukan JSON, tanpa sandi lama, tanpa kode MFA, kode cadangan dipakai dua kali | Bertahan | SS, AI |
| Sandi atau hash di log, audit, galat, respons, argumen CLI | Tidak ditemukan; stdout CLI memuat sandi satu kali (disengaja) | AI, tinjauan |
| Sandi di URL saat form dikirim sebelum hidrasi | **Tembus** (R-51), diperbaiki | E2E |
| Pemilik tanpa MFA membaca keuangan, kontak, order | **Tembus** (R-48), diperbaiki | SS, OR, E2E |
| Pembaca chat lebih cepat, lalu daftarkan MFA sendiri | **Pemilik tidak bisa pulih tanpa terminal** (R-50), diperbaiki | SS |
| Mengunci akun pemilik dengan sandi salah | Bisa (R-52), terbuka | tinjauan |

## Perubahan di luar fitur

- Tes lama yang memakai sesi pemilik kini menandai sesi "lolos MFA, tidak segar" (`lolosMfa`). Asersi MFA aksi sensitif tidak berubah. Dua asersi di AI diperketat (pemilik sesudah ganti sandi belum boleh membaca data).
- `perf-run.ts` dan `perf-browser.ts` menandai sesi pemilik di DB `ngajigaes_perf*` (`scripts/lib/perf-mfa.ts`); tanpa itu uji beban T3 Hermes menjadi 403. Diuji dengan 1.000 order, nol galat.

## Belum dikerjakan

- `deploy/latihan/bukti-proksi.sh` (bukti SSE) masuk sebagai pemilik tanpa MFA dan sekarang akan mendapat 403 pada `/api/v1/events`. Di luar batas tugas (`deploy/**`).
- Akun keuangan dengan `mfa_required` yang belum mendaftar MFA tetap bisa membaca data (perilaku peran lain tidak diubah). Putuskan sebelum ada pengguna keuangan.
- Belum dicoba di server nyata, lewat Compose atau di HP. Driver log Docker di server belum diperiksa: keluaran `--sementara` bisa tersimpan bila lognya diteruskan ke journald atau layanan lain.

## Hasil uji

| Perintah | Hasil |
|---|---|
| lint, typecheck | bersih |
| `npm test` | 863 lulus |
| `test:integration` (basis data baru) | 514 lulus |
| build | lulus |
| e2e demo | 175 lulus, 7 dilewati |
| e2e P4 | 13 lulus |
