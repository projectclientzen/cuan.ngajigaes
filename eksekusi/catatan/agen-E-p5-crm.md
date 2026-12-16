# Catatan Agen E · P5 CRM dan pipeline

Branch `agen/p5-crm` (dari `main-g5fjx8` 9e93037, sudah menggabung main-g5fjx8 sampai 6e95ec8). Bahasa dan angka di bawah dari lingkungan lokal, 16 Des 2026. `STATUS.md` dan `UJI.md` tidak diubah (tugas orchestrator).

## Cara menjalankan

- **Demo (tanpa PostgreSQL):** `cd app && npm run dev` → /masuk → "Masuk ke simulasi" → Kontak, Pipeline CRM, Tugas CS. Data in-memory per proses (`src/server/crm/demo.ts`), jam CRM demo 15 Des 2026 07.20 WIB. Reset: `POST /api/v1/demo/crm {"action":"reset_clock"}` atau restart. Majukan jam: `{"action":"advance","minutes":120}`.
- **Test (PostgreSQL):** `npm run db:up && export DATABASE_URL=$(cat .pgdata/database-url) && npm run db:migrate && npm run db:seed:test && npm run db:seed:crm`, lalu `APP_MODE=test npm run dev`. Worker: `npm run worker:crm`. Seed CRM menghasilkan 4 alur (satu aktif) dan 48 peserta, sama dengan demo.
- Rute: `/kontak`, `/kontak/[id]`, `/tugas`, `/pipeline`, `/pipeline/[id]/editor`, `/pipeline/[id]/pantau`.

## Yang dibangun

- **Migrasi 0500–0504:** pipelines, workflows (versi, status draft/active/superseded/retired, `revision` untuk 409), steps (`step_key` stabil), flow_edges (port, unik per port), trigger penguncian versi non-draf, deteksi siklus dan satu pemicu saat aktivasi di basis data; offers, deals (order asal terpisah dari order hasil, menang butuh `paid_at` lewat trigger), stage_history, tasks, contact_tags; runs (unik `pipeline_id + trigger_key` lintas versi), flow_tokens (`revision`, unik per peserta), flow_history (append-only), crm_clock; fungsi `ng_contact_consent` dan `ng_contact_products` (kepemilikan lewat bundel, tahan siklus); `workflows.activation_key` (idempotensi). `bundle_lines` milik migrasi 0350 (P3), tidak dibuat di sini.
- **Domain murni** `src/domain/pipeline/`: skema konfigurasi bertipe (zod, tanpa eval), validator, aturan tiga nilai, **satu evaluator** (`engine.ts`) untuk simulasi, runtime PostgreSQL dan demo, simulasi jam virtual, 4 templat, registri template pesan simulasi.
- **Server** `src/server/crm/`: runtime (penemuan pemicu tanpa backfill, token dikunci `FOR UPDATE`, efek dalam transaksi + outbox), pipelines, contacts, tasks, adaptor demo. Pembatasan toko/PIC/produk di setiap fungsi; `pipelines.activate` sensitif (MFA segar di test/live).
- **UI** sesuai brief bagian 6 dan prototipe: editor kanvas (blok, port, zoom, sesuaikan, urungkan/ulangi, geser dengan pointer atau panah, semua tindakan juga lewat daftar dan pilihan tujuan, tanpa seret), simpan otomatis dengan status, konflik 409 (muat terbaru / simpan salinan), validasi lokal + server dengan penanda blok, simulasi, tinjau versi + diff, jeda/lanjut/batal/kembalikan versi, Pantau (kanvas dan daftar, alasan per peserta).

## Keputusan dan selisih dari desain

- Keputusan pemilik 16 Des: Kontak dan Pipeline jalan di APP_MODE=demo (in-memory). Respons API identik dengan jalur PostgreSQL; UI tidak membedakan.
- `unknown` wajib tersambung pada setiap blok kondisi; pemeriksaan ulang terbatas (maks 5) di konfigurasi kondisi, bukan siklus di graf. Blok pesan menahan dan memeriksa ulang 3 kali lalu membuat tugas CS.
- Pembayaran/kepemilikan **membangunkan** jeda lebih awal (alur lanjut ke cabang berikutnya), sedangkan STOP **membatalkan** token yang masih bisa mengirim pesan, juga saat alur dijeda. Pesan selalu melewati pemeriksaan wajib di evaluator.
- Pesan: hanya dicatat di `flow_history` (`message_recorded`). Template pesan adalah registri simulasi (`messages.ts`); templat WooWa nyata dan transport adalah P6.
- Akun yang dibatasi produk saja tidak membuka kontak/alur; akun PIC hanya kontak yang ditugaskan.
- Tampilan: blok 204×82, panel properti 286/260 px, navigator "Daftar blok" tetap tampil (jalur keyboard/ponsel). Pemilih blok baru berupa menu "Tambah blok". Bukan dari gambar: halaman Tugas, Pantau, dialog simulasi dan tinjau (brief menyebut tambahan).

## Hasil uji (angka aktual)

| Perintah | Hasil |
|---|---|
| `npx eslint .` | 0 error, 0 peringatan pada kode proyek |
| `npx tsc --noEmit` | bersih |
| `npm test` | 27 berkas, 405 lulus (termasuk 31 domain alur + 12 adaptor demo CRM) |
| `npm run test:integration` | 19 berkas, 184 lulus (13 uji CRM baru terhadap PostgreSQL) |
| `npm run build` | lulus |
| e2e P5 (`p5-crm.spec.ts`, mode demo) | 12 lulus; bukti `p5-bukti.spec.ts` 3 lulus |

## Pemenuhan ID uji

- **U02** integrasi `crm.test.ts` (checkout → order, pemulihan dibatalkan, `paid_at` null, deal menunggu bayar).
- **U07** integrasi (pemilik bundel tidak ditawari, pembeli lain ditawari, order asal ≠ hasil, unik per order+penawaran) + unit demo + e2e kontak.
- **U18** e2e F09 (salin/ubah timer/sambung cabang/buka ulang) + simulasi menyorot jalur.
- **U19** integrasi + unit + e2e (siklus, cabang tanpa tujuan, pesan tanpa template: aktivasi 422 dengan penanda blok, versi aktif tetap berjalan).
- **U20** integrasi (peserta lama resume 60, baru 100 dari menit 10, keduanya berhenti bila lunas) + e2e.
- **U21** integrasi (jeda, STOP saat dijeda, lanjut, rollback tidak menghidupkan token) + e2e STOP.
- **F09, F10, F11** e2e (`p5-crm.spec.ts`); **F15** (bagian P5) e2e responsif 320/390/768 tanpa scroll horizontal.
- Status UJI.md belum diubah; usulan: U02, U07, U18–U21 → Lulus lokal; F09–F11 → Lulus lokal (simulasi).

## Masih simulasi / belum

- Semua data dan pesan sintetis; tidak ada transport WooWa, tidak ada pesan keluar (diuji: `fetch` tidak dipanggil, e2e tidak ada request eksternal).
- Pemicu dari event Scalev asli belum disambung: runtime menemukan pemicu dengan memindai `orders`/`intents` (tick worker `worker:crm`). File Scalev tidak disentuh.
- Tautan order hasil penawaran (upsell/cross-sell) ke order tujuan yang terverifikasi belum ada (butuh tautan bertanda dari P6).
- Demo: data checkout (intents) tidak ada, jadi fakta checkout "belum pasti" di demo.
- Tidak diuji: Pantau 100.000 peserta, beban p95.

## File bersama yang disentuh

`src/domain/permissions.ts` (5 izin baru, `pipelines.activate` sensitif), `package.json` (skrip `worker:crm`, `db:seed:crm`), `src/server/repo/postgres.ts` (`getPipelineCount` menghitung alur nyata bila ada), `tests/unit/auth-akses.test.ts` (daftar izin sensitif). Migrasi hanya 0500–0504.

## Langkah berikutnya

Sambungkan pemicu Scalev ke `runTick` (atau panggil `appendOutbox` + tick dari apply), ganti registri template dengan tabel P6, hubungkan SSE `pipeline`/`contact` ke Pantau, tautan order hasil penawaran.
