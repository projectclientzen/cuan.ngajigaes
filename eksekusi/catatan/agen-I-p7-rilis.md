# Catatan Agen I · P7 Rekomendasi, pengujian akhir dan kesiapan rilis

Branch `agen/p7-rilis` dari `main-g5fjx8` (3eeb9a5). Tanpa konektor asli, deploy, DNS, pesan nyata atau akun asli. Migrasi baru hanya `0800_saran_keputusan_iklan.sql` (di rentang 0800–0849); migrasi lama tidak diubah. `bukti/P1`, `P3-produk`, `P3P4`, `P4`, `P5`, `P6` dipulihkan dengan `git checkout` setelah e2e. Bukti baru di `bukti/P7/` (1440 dan 390).

## Cara menjalankan

```sh
cd app && npm ci && npm run db:up
export DATABASE_URL=$(cat .pgdata/database-url)
npm run db:migrate && npm run db:seed:test      # termasuk 0800
npm run dev                                     # demo: /iklan, /iklan/AD-004, /ringkasan
npm run build && npm run perf:seed && npm run perf:run     # beban 100.000 order; perf:browser untuk Chromium
npm run ops:check | ops:drill | ops:snapshot | ops:verify  # operasi (lihat OPERASI.md)
```
Playwright di cloud memakai `pw.cloud.config.ts` sementara (tidak di-commit, ada di `.git/info/exclude`).

## 1. Mesin saran (PRD 17)

- **Domain murni** `src/domain/saran.ts`: prioritas 1 kualitas data → 2 batas biaya (pagu habis, batas rugi ≥ 2× target CPA tanpa paid, margin tidak positif) → 3 turunkan → 4 fatigue → 5 naikkan → 6 pertahankan. Pagu habis dievaluasi lebih dulu, selalu menjadi peringatan (juga saat data ditahan) dan mengalahkan "naikkan" (U11). Dua rentang matang berurutan sama panjang, sampel minimum (10 paid, 2.000 impresi per periode, kecuali batas rugi), batas CPA dari penjualan bersih − HPP − biaya variabel, target = batas − kontribusi (contoh PRD: 75.000 / 50.000 / ROAS 1,33 dan 2,00 terbukti di unit test). Jeda 72 jam dan "bukti matang baru" setelah perubahan yang dicatat dilaksanakan. Semua ambang di `SaranParams` (zod), berversi, dua profil: `PRD_PARAMS` (live, 7/7) dan `FIXTURE_PARAMS` (demo/test, 15/0 karena fixture reach/frekuensi hanya ada untuk 1–15 Des dan 16–30 Nov).
- **Server** `src/server/saran.ts` (masukan: periode matang, ekonomi per produk dari HPP berversi, pagu dari `monthly_plans`, kesehatan Meta, PIC = pemilik produk, keputusan terdahulu), `saran-keputusan.ts` (memori demo dan PostgreSQL), `decisions.ts` (ditulis ulang: kunci saran basi 409, `data_hold` tak bisa disetujui, `applied` hanya untuk usulan naik/turun, PIC divalidasi, idempoten).
- **API**: `GET /api/v1/ads/suggestions`, `GET|POST /api/v1/ads/rules` (versi parameter append-only, `settings.write` + MFA segar), `POST /decisions` diperluas (`suggestion_key`, `pic_id`, `applied`), `AdInsightRow.suggestion`, `AdDetailResponse.decision_history|decision_pics`.
- **Migrasi 0800**: `ad_rule_versions` dan `ad_decisions` (append-only, unik `(store, user, idem_key)`, `applied` terpisah dari persetujuan).
- **UI** sesuai desain yang ada, tanpa tombol ubah budget: badge saran menggantikan kolom Status di tabel iklan, `SuggestionPanel` di detail (alasan, periode ini vs sebelumnya, batas/target CPA, sisa pagu, versi aturan, PIC, tinjau berikutnya), dialog keputusan (PIC, "sudah saya lakukan manual"), prioritas ringkasan menunjuk saran paling mendesak.
- **Beda dari desain/lama**: prioritas ringkasan kini AD-006 (batas rugi) bukan AD-004 (fatigue); label status tabel iklan sekarang label saran ("Fatigue", "Batas rugi", "Naikkan", ...) bukan "Cek materi". Bidang lama `evaluation` tetap ada di API untuk kompatibilitas.

## 2. Beban 100.000 order, 10 pengguna

Hasil lengkap dan cara mengulang: `eksekusi/bukti-perf/README.md`. Awal gagal (p95 8,3 dtk). Perbaikan: cache daftar order per toko berbasis sidik jari data (divalidasi tiap permintaan), repository singleton di `globalThis` (Next memuat modul per rute), join rentang versi HPP menggantikan subkueri per baris, `work_mem=32MB`. Akhir: p95 ringkasan 1.959 ms (≤ 3.000, lulus lokal), campuran 1.876 ms; browser p95 4,7 dtk untuk 10 Chromium di mesin yang sama dicatat terpisah. Tanpa migrasi indeks baru.

## 3. Operasi dan latihan restore

`eksekusi/OPERASI.md`; skrip `ops-backup.sh`, `ops-restore.sh`, `ops-drill.sh`, `ops-check.ts`, `ops-snapshot.ts` (`scripts/lib/ops.ts`). Latihan lokal lulus pada DB uji dan DB 100.000 order (log `eksekusi/bukti-ops/`): backup age, restore ke DB baru, pembayaran/opt-out/pesan terkirim identik, pengiriman ditutup otomatis, kunci salah/berkas rusak/data berubah terdeteksi.

## 4. Hasil perintah (HEAD di bagian laporan)

| Perintah | Hasil |
|---|---|
| `npx eslint .` | 0 error, 2 peringatan (hanya `pw.cloud*.config.ts` lokal, tidak di-commit) |
| `npx tsc --noEmit` | bersih |
| `npm test` | 36 berkas, 547 lulus |
| `npm run test:integration` | 26 berkas, 259 lulus |
| `npm run build` | berhasil |
| e2e demo (`pw.cloud.config.ts`) | 137 lulus, 7 dilewati (spesifikasi bukti bergerbang env) |
| e2e P4 PostgreSQL (`pw.cloud.p4.config.ts`) | 10 lulus |
| perf (`perf:run`) | ringkasan 10 pengguna p50 1.518 / p95 1.959 ms, 0 galat |

Satu kegagalan sementara: `woowa.test.ts` (U04) gagal sekali pada run pertama setelah beban berat, lulus saat sendiri dan di dua run penuh berikutnya. Tidak diselidiki lebih jauh.

## 5. UJI.md

53 ID: 40 Lulus lokal (simulasi), 2 Belum diuji (U07 sebagian, F16 sebagian), 11 Menunggu bukti eksternal (H01–H08, H10, U24, U25). Tes baru: `domain-saran`, `api-saran`, `saran-pg`, `ops-pemulihan`, `domain-ads-fe07` (F05), e2e `p7-saran` dan `p7-responsif` (F15 lintas modul). Tidak ada ID yang diklaim lulus eksternal.

## 6. File bersama yang disentuh

`src/server/{ads,decisions,overview}.ts` (ads: saran di baris dan detail; decisions: ditulis ulang; overview: prioritas), `src/server/repo/{index,postgres}.ts` (singleton + cache order), `src/server/finance/pg.ts` (join HPP berentang), `src/server/db/pool.ts` (`work_mem`), `src/types/api.ts` (field saran/keputusan), `src/components/ui/StatusBadge/*` (`suggestionBadge`), `src/app/(app)/iklan/*` dan `src/features/ads/*`, `src/features/shared.module.css` (kelas `.check`), `package.json` (skrip perf/ops), `.env.example`, tes lama yang disesuaikan: `tests/unit/api-data.test.ts` (prioritas → AD-006), `tests/e2e/p1-iklan.spec.ts` dan `tests/e2e-p4/p4-iklan.spec.ts` ("Cek materi" → "Fatigue"), `tests/integration/repo-postgres.test.ts` (saran dan prioritas iklan dikecualikan dari perbandingan demo vs sesi simulasi tanpa UUID).

## 7. Langkah berikutnya

Kalibrasi ambang dengan histori bisnis; ganti tanggal order dengan tanggal klik setelah H07; fee dan refund per produk untuk batas CPA; UI rekonsiliasi Meta; alarm aktif ke pemilik; retensi data; U07 order upgrade; F16 grafik; unggah `OPERASI.md` ke staging nyata dan latihan restore dari penyimpanan luar VPS.
