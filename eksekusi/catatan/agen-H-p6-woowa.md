# Catatan Agen H · P6 WooWa dan broadcast (transport tiruan)

Branch `agen/p6-woowa` dari `main-g5fjx8` c324880. `STATUS.md`, `UJI.md`, `bukti/P1` dan `bukti/P3-produk` tidak diubah (tugas orchestrator). Migrasi baru hanya 0700.

## Cara menjalankan

- **Demo (tanpa PostgreSQL):** `cd app && npm run dev` → /masuk → "Masuk ke simulasi" → Broadcast. Jam sama dengan jam Pipeline CRM (15 Des 2026 07.20 WIB, di luar jam kirim). Panel "Kontrol simulasi" di detail broadcast: Majukan jam, Jalankan antrean, atur hasil transport (timeout, tolak), callback "sampai" dan balasan STOP per penerima. Reset: `POST /api/v1/demo/crm {"action":"reset_clock"}`.
- **Test (PostgreSQL):** `npm run db:up && export DATABASE_URL=$(cat .pgdata/database-url) && npm run db:migrate && npm run db:seed:test`, lalu `APP_MODE=test npm run dev`. Worker: `npm run worker:woowa` (dan `worker` untuk job pascapembelian). Nomor telepon sintetis ditambahkan tes sendiri; belum ada `seed-woowa` (lihat "Belum").
- Rute UI: `/broadcast`, `/broadcast/[id]`. API: `/api/v1/broadcasts[/id[/preview|approve|schedule|pause|resume|cancel|messages]]`, `/api/v1/woowa/{status,emergency-stop,recover,messages/[id]/check}`, `/api/v1/demo/woowa` (hanya demo/test).

## Yang dibangun

1. **Transport** `src/server/woowa/`: antarmuka `WoowaTransport` (send, lookup, ready), `RecordingTransport` (merekam, hasil dapat diskrip: terima, tolak sementara/permanen, timeout diterima/hilang), `LockedWoowaTransport` (adaptor nyata TERKUNCI: `ready()=false`, send/lookup melempar; tanpa satu pun kode jaringan karena kontrak API WooWa belum divalidasi). `selectTransport`: demo/test selalu perekam walau flag keliru (env.ts sudah memaksa flag mati; ini lapisan kedua); live dengan `WOOWA_SEND_ENABLED` dan `CONNECTORS_ENABLED` hanya mendapat adaptor terkunci. Tes: `fetch`, `http`, `https`, `net.connect` dipantau (nol panggilan) dan kode `src/server/woowa/*` dipindai (tidak boleh memuat `fetch(`, `node:http(s)`, dst). Integrasi dan e2e juga memantau request keluar.
2. **Domain murni** `src/domain/woowa/`: normalisasi nomor E.164 (empat format sama menjadi satu kunci), STOP hanya bila seluruh pesan, audiens (satu alasan utama per kontak, jumlah selalu cocok, STOP satu profil memblokir seluruh nomor itu), `decideSend` (satu fungsi untuk semua sumber), mesin status dan bukti, katalog template (alur P5 tetap + promo + pascabeli).
3. **Alur broadcast** `broadcasts.ts`: draf → segmen → dedup nomor → pengecualian → pratinjau → persetujuan pemilik (beku daftar calon, terikat versi) → jadwal atomik → evaluasi ulang per penerima di pengendali. Mengubah isi menaikkan versi dan memutus persetujuan. Revisi kunci optimis (409). Izin baru: `broadcasts.read|write|approve|control`. CS: baca, draf, jeda, batal, henti darurat; hanya pemilik: setujui, jadwal, lanjut, pulihkan (`approve` sensitif: MFA segar di test/live).
4. **Satu pengendali per tujuan** `controller.ts`: (A) di bawah kunci tujuan (memori: mutex; PostgreSQL: `pg_advisory_xact_lock`) periksa semuanya lalu tandai `sending`; (B) request ke transport tanpa menahan kunci; (C) catat hasil. Pemeriksaan berurutan: STOP/izin, batas waktu, status bayar/checkout/kepemilikan (tidak terverifikasi = tahan, lalu batal setelah 8 kali), tautan, versi, template, mode, frekuensi (1 pesan otomatis/24 jam, 2 promosi/7 hari, lintas kampanye dan sumber), lalu tahan (henti darurat, jeda, sesi, jam 09.00–18.00 WIB, kuota harian 250). Timeout = `unknown`; tidak ada kirim ulang sampai `checkMessageStatus`; tidak ditemukan hanya membuka percobaan ulang bila penyedia dapat dicari otoritatif (kunci idempotensi sama). Callback idempoten (`message_events` unik per kunci, append-only). `delivered/read/replied` wajib punya `evidence_event_id` (CHECK di basis data). Prioritas: pengingat bayar mendahului pemulihan checkout, dst.
5. **Jeda, batal, henti darurat, pemulihan:** pemulihan menuntut tiga konfirmasi dan ditolak server bila masih ada pesan `sending/unknown`; pesan antre diperiksa ulang satu per satu setelah pemulihan.
6. **Alur P5 dan pascapembelian ke transport yang sama:** `applyEffect` (PostgreSQL) memanggil `enqueueFlowMessage` dalam transaksi yang sama dengan perpindahan token (kunci `flow:<token>:<langkah>`); demo menarik pesan lewat jembatan `messagingBridge` di `crm/demo.ts`. Handler `outbox:order.postpurchase` kini membuat satu pesan per order (`postpurchase:<orderId>`), dikirim worker WooWa; order belum lunas dibatalkan, status tidak pasti ditahan. STOP/opt-out CS (`optOutContact`) kini juga membatalkan antrean pesan dan memblokir nomor lintas profil.
7. **UI** `/broadcast` sesuai gambar acuan (daftar draf, kelayakan kontak, alur otomatis) ditambah detail dengan langkah Segmen → Pesan → Tinjau → Persetujuan → Jadwal → Hasil, rincian audiens dengan contoh tersamarkan, pratinjau (data lengkap, nama kosong, tautan kosong), konfirmasi akhir bermode (Simulasi), hasil per status dengan bukti, henti darurat dan pemulihan, kontrol simulasi. Bukti `bukti/P6/` (1440 dan 390).

## Migrasi 0700

`broadcasts` (CHECK status butuh penyetuju dan daftar beku, trigger kunci isi setelah dijadwalkan), `broadcast_recipients` (satu penerima eligible per nomor), `messages` (unik `(store_id, dedup_key)`, CHECK bukti untuk delivered/read/replied), `message_events` (append-only, unik per kunci), `message_attempts` (append-only), `message_blocks`, `woowa_sender`. Pekerjaan penjadwalan memakai tabel `jobs` (`outbox:broadcast.dispatch`, dedupe `broadcast:<id>`).

## Keputusan dan selisih

- Broadcast sekali kirim memakai tabel sendiri, bukan `workflows`/`steps` (tanpa diagram); `runs/recipients` ERD diganti `broadcast_recipients` + `messages`.
- Status template ada di katalog kode (`approved`), bukan tabel: persetujuan template nyata datang dari WooWa dan menunggu validasi. Registri P5 tetap dipakai editor alur; P6 memperluas, tidak mengubah isinya.
- Perubahan pesan memakai `OutboxKind` "contact" karena CHECK `change_outbox.entity_kind` ada di migrasi lama.
- Biaya per pesan ditampilkan Rp0 (WooWa Eco bulanan) dengan label "perlu diverifikasi"; angka itu asumsi dari PRD 11, bukan data penyedia.
- Batas kirim (09.00–18.00, 1/24 jam, 2/7 hari, kuota 250, jeda ulang 5/15/45 menit) adalah parameter uji (`DEFAULT_LIMITS`).
- Nomor tujuan: HMAC (`IDENTITY_KEY`, kunci dev tetap di demo/test, live wajib) dan nilai AES-GCM; nomor mentah tidak ada di tabel pesan, respons, log, audit.
- Identitas telepon wajib terverifikasi untuk dikirimi (ERD 9); nomor ganda dua format lolos indeks unik karena hash mentah berbeda, dan dideteksi saat normalisasi.
- Pemeriksaan otomatis pesan `unknown` menunggu 2 menit supaya status "belum diketahui" tetap terlihat; tombol Periksa status seketika.

## Hasil uji (angka aktual)

| Perintah | Hasil |
|---|---|
| `npx eslint .` | 0 error (satu peringatan hanya pada berkas konfigurasi Playwright sementara, tidak di-commit) |
| `npx tsc --noEmit` | bersih |
| `npm test` | 32 berkas, 487 lulus |
| `npm run test:integration` | 23 berkas, 228 lulus, 0 skip (setelah `db:migrate` + `db:seed:test`) |
| `npm run build` | lulus |
| e2e demo | 116 lulus + 6 dilewati (bukti P3 seperti sebelumnya); P6: 5 fungsional + 1 bukti |
| e2e P4 (PostgreSQL) | 8 lulus |

## ID uji yang dipenuhi (usulan, UJI.md tidak diubah)

- **U03**: unit `woowa-controller` + integrasi `woowa.test.ts` (bayar sebelum kirim = batal PAID; status tidak terverifikasi = tahan, bukan kirim; transport tidak dipanggil).
- **U04**: unit + integrasi (nomor dua format = satu penerima; STOP menghentikan sisa antrean lintas dua kampanye dan alur, mencabut izin semua profil nomor itu, simpan bukti, callback ganda tidak mengulang) + API demo.
- **U05**: unit + integrasi (timeout → unknown, nol kirim ulang sebelum verifikasi, ditemukan → accepted, tidak ditemukan otoritatif → satu percobaan ulang dengan kunci sama, penyedia tidak otoritatif/lookup gagal → tetap unknown).
- **U22**: unit + integrasi (callback ganda satu baris, sampai hanya dengan bukti, telat tidak memundurkan, tanpa bukti tetap "Bukti sampai tidak tersedia").
- **U21 (bagian P6)**: pesan alur dibatalkan saat STOP walau alur dijeda sudah dari P5; antrean pesan ikut dibatalkan.
- **F10 (bagian transport)**, **F12**: e2e `p6-woowa.spec.ts` (klik ganda = satu job dan satu set pesan; status tak diketahui tidak ditandai sampai; tanpa request keluar), integrasi 3 jadwal serentak = 1 sukses.
- **F15 (P6)**: e2e 320/390/768 tanpa scroll horizontal.

## File bersama yang disentuh

`src/domain/permissions.ts` (4 izin baru, `broadcasts.approve` sensitif, STORE_WIDE), `tests/unit/auth-akses.test.ts` (daftar sensitif), `src/server/crm/demo.ts` (jembatan WooWa, efek pesan, hook opt-out), `src/server/crm/runtime.ts` (efek pesan → antrean), `src/server/crm/contacts.ts` (opt-out membatalkan antrean dan memblokir nomor), `src/server/crm/demo-control.ts` (putaran kirim setelah jam), `workers/scalev.ts` (handler pascapembelian), `workers/index.ts` (impor worker WooWa), `package.json` (skrip `worker:woowa`). Tidak menyentuh file P3↔P4 (produk, keuangan, /iklan, migrasi 0600).

## Masih simulasi / belum

- Semua pesan direkam, tidak ada pengiriman, tidak ada request ke WooWa atau penyedia WA. Adaptor nyata terkunci; kontrak API (kirim, status, webhook, tanda tangan) belum divalidasi.
- Webhook WooWa publik tidak dibuat (callback masuk lewat `recordProviderEvent`, dipicu kontrol simulasi); tidak ada verifikasi tanda tangan karena kontrak belum ada.
- Mode Uji internal dan Produksi bisa dibuat sebagai draf tetapi Produksi tidak dapat disetujui; uji internal memakai transport perekam sampai ada mandat, nomor uji, validasi sesi dan persetujuan.
- Tidak ada `seed-woowa` untuk APP_MODE=test (nomor telepon dibuat oleh tes); halaman `/broadcast` di mode test kosong sampai identitas telepon terverifikasi ada.
- SSE untuk perubahan pesan memakai kind "contact"; UI daftar pesan memuat ulang saat angka hasil berubah, bukan lewat aliran khusus.
- Tautan bayar/pemulihan dibentuk dari `pay_ref`/`recovery_ref` dengan domain contoh; bentuk nyata menunggu validasi Scalev.
- Laporan hasil belum memuat metrik pemulihan 72 jam dan penawaran 7 hari (PRD 12), dan belum ada kirim ulang pesan gagal.
- Tidak diuji: antrean 100.000 penerima dan beban p95.

## Langkah berikutnya

Seed telepon untuk mode test, metrik pemulihan/penawaran, tautan order hasil penawaran (U07 lanjutan), webhook WooWa setelah kontrak divalidasi, uji internal berizin.
