# Sampel Fase 0 (SINTETIS)

Semua berkas di `scalev/` dan `woowa/` SINTETIS: dibuat tangan mengikuti bentuk yang diasumsikan adaptor
(`src/server/scalev/payload.ts`) dan kontrak kanonik WooWa (`src/server/woowa/transport.ts`, `model.ts`).
Setiap berkas membawa `_meta.sintetis: true`. Bentuk event Scalev dan WooWa NYATA belum diketahui.

Fungsinya hanya melatih alat:

    npm run fase0:cocokkan -- --sumber scalev --masuk tests/fixtures/fase0/scalev
    npm run fase0:cocokkan -- --sumber woowa  --masuk tests/fixtures/fase0/woowa

Hasilnya selalu berlabel LATIHAN. Sampel sintetis tidak boleh dipakai sebagai bukti Fase 0.
Sampel nyata (yang sudah disamarkan) diletakkan di folder lain, mis. `fase0-samar/`, bukan di sini.
Nomor `0812-0000-0001` dan semua ID (`SCV-SIN-*`, `WW-SIN-*`) fiktif. Tanda tangan dihitung dari rahasia palsu.
Berkas dihasilkan ulang bila bentuk berubah; ubah bersama tes `tests/unit/fase0.test.ts`.
