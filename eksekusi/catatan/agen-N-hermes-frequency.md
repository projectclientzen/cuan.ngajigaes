# Agen N: perbaikan frequency dari validasi live Hermes

## Sumber
Validasi live Hermes (19 Des 2026, branch `hermes/meta-validasi`) terhadap akun iklan nyata. Meta mengirim `frequency` dengan 5-6 desimal ("1.11617", "1.141288"). Kolom `ad_period_metrics.frequency` bertipe `numeric(10,4)` dan `validatePeriodRow` hanya menerima ≤4 desimal, sehingga setiap sinkron periode gagal `INVALID_ROW`.

## Diambil
- Commit `204dff3` (cherry-pick -x): `freqOrNull` di `app/src/server/meta/http-client.ts` (bulatkan 4 desimal; null/""/undefined/negatif/NaN menjadi null) dan `app/scripts/validate-meta-live.ts`.
- `freqOrNull` kini diekspor agar bisa diuji.
- Skrip: ID akun di komentar diganti `<ID_AKUN>`; ditambah penolakan jalan bila `APP_MODE` bukan `live` (penolakan `CONNECTORS_ENABLED` sudah ada). Ke Meta hanya GET lewat `HttpMetaReadClient`. Tidak diimpor build, worker, atau tes, dan tidak ada skrip npm. Tidak dijalankan di sini (tanpa token, tanpa panggilan ke graph.facebook.com).
- Pesan commit hasil cherry-pick disamarkan (ID akun asli diganti `<ID_AKUN>`). Riwayat branch Hermes tidak diubah.

## Ditolak
- `f7ab6c1` (rekonsiliasi H02 versi Hermes): sudah digantikan rekonsiliasi Agen J (`src/server/meta/rekonsiliasi*.ts`, migrasi 0900). Mengambilnya akan menggandakan logika dan bentrok.

## Tes
- Unit (`tests/unit/meta-domain.test.ts`): 1.141288 menjadi 1.1413, 1.11617 menjadi 1.1162, ≤4 desimal tetap, null/""/undefined/negatif/NaN menjadi null, dan lewat klien HTTP tiruan.
- Integrasi (`tests/integration/meta-csv-atribusi.test.ts`): klien HTTP tiruan (GET saja) dengan frequency 6 desimal lolos `runPeriodSync` dan tersimpan 4 desimal.

## Catatan
Pembulatan 4 desimal membuang presisi di bawah 0,00005; tidak berpengaruh pada penilaian fatigue. Migrasi 0401 tidak diubah.
