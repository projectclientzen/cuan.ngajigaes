# Kontrak API WooWa (dari dokumentasi resmi)

Dibaca orchestrator 22 Des 2026 dari `https://woo-wa.com/api-documentation/` dan koleksi Postman `https://api.woo-wa.com/collection.json` (tautan dari pemilik). Belum diuji dengan akun nyata. Tidak ada kunci di catatan ini.

## 1. Jenis layanan

WooWa punya tiga layanan, semuanya **otomasi WhatsApp tidak resmi** (bukan WhatsApp Business API resmi Meta):
1. Woowa Server: mengotomasi web.whatsapp di server WooWa 24 jam.
2. Woowa Chrome Extension: mengotomasi web.whatsapp di browser komputer pemilik.
3. Woowandroid: mengotomasi WhatsApp di ponsel lewat Accessibility Service.

Paket pemilik "WooWa Eco Bulanan" (PRD 11). Pemilik (22 Des): "Eco kayanya", tanpa menyebut jenis layanan. Dugaan kuat Woowa Server, karena PRD 11 menyebut Get Key dan Set Webhook di menu My WhatsApp dashboard dan koneksi lewat scan QR (`generate_qr`, `qr_status`). Pastikan saat uji pertama: perangkat tersambung lewat scan QR di dashboard = Woowa Server.

## 2. Dasar teknis

| Hal | Isi dokumentasi |
|---|---|
| Base URL | `https://notifapi.com` (variabel `{{base_url}}` di koleksi) |
| Autentikasi | Field `key` di **body JSON** setiap permintaan (bukan header) |
| Metode | Hampir semua `POST` dengan body JSON |
| Format nomor | `phone_no` seperti `6289xxx` (kode negara 62, tanpa `+`) |

## 3. Endpoint yang relevan untuk aplikasi

| Endpoint | Body | Kegunaan di aplikasi |
|---|---|---|
| `POST /send_message` | `phone_no`, `key`, `message` | Kirim teks (sinkron) |
| `POST /async_send_message` | sama | Kirim teks (antre di WooWa); pilihan utama untuk worker |
| `POST /send_image_url`, `/send_file_url` (+ versi `async_`) | + URL berkas | Kirim gambar/berkas (e-book, sertifikat webinar) |
| `POST /check_number` | `phone_no`, `key` | Cek nomor terdaftar WhatsApp sebelum masuk antrean |
| `POST /status_msg_id` | `key`, `msg_id` | Status satu pesan (untuk bukti terkirim) |
| `POST /report_json` | `key`, `time_choose` (`today`, `yesterday`, `7days`, `month`, `month_back`) | Rekap kiriman untuk rekonsiliasi harian |
| `POST /info`, `/qr_status` | `key` | Kesehatan perangkat/sesi (alarm bila terputus) |
| `POST /webhook` | `key`, `action` (`set`/`get`/`unset`), `url`; header `x-output: standard_json` | Pasang URL penerima pesan masuk |
| `POST /scheduler`, `/sch_check`, `/sch_remove` | (lihat koleksi) | **Tidak dipakai**: jadwal tetap di aplikasi agar cek ulang izin/status berjalan tepat sebelum kirim |

Endpoint grup (`*_group_id`, `get_group_id`, `getGroupMember`) tidak dibutuhkan untuk after-sales.

## 4. Yang TIDAK dijelaskan dokumentasi

1. Format respons sukses/gagal tiap endpoint (bentuk JSON, kode galat, letak `msg_id`).
2. **Bentuk payload webhook pesan masuk** (field nomor pengirim, teks, waktu, ID pesan).
3. **Tanda tangan atau secret webhook**: tidak ada. Siapa pun yang tahu URL bisa mengirim data palsu.
4. Callback status terkirim/dibaca: tidak ada; status harus ditarik lewat `status_msg_id` atau `report_json`.
5. Batas laju, jeda antar pesan yang aman, dan panduan anti-blokir.
6. Mode uji/sandbox: tidak ada.

## 5. Akibat untuk desain dan yang sudah dibangun (agen W)

Semua di bawah teruji hanya terhadap server tiruan 127.0.0.1. Belum ada satu pun panggilan ke notifapi.com.

| Temuan | Yang dibangun (`app/src/server/woowa/`) |
|---|---|
| Kunci di body JSON | `notifapi.ts` membaca `WOOWA_API_KEY` dari env server. Body permintaan dan respons mentah tidak pernah dicatat, nomor disamarkan, pengalihan (redirect) ditolak agar kunci tidak terbawa ke host lain |
| Adaptor harus mati di luar produksi | Dipilih hanya bila `APP_MODE=live`, `WOOWA_SEND_ENABLED=true`, `CONNECTORS_ENABLED=true` dan kunci ada. Flag menyala tanpa kunci = adaptor terkunci (semua ditahan). Selain itu perekam. Demo tidak bisa membuatnya; test hanya ke 127.0.0.1 |
| Bentuk respons tidak diketahui | `parse.ts`: berhasil hanya bila ada `msg_id`/`message_id` tanpa tanda gagal. Selain itu pesan `unknown`, ditahan, tidak dikirim ulang |
| Ulang percobaan | Kirim: diulang hanya bila permintaan pasti belum sampai (koneksi ditolak, DNS). 5xx atau timeout saat kirim = `unknown`, TIDAK diulang (bisa ganda). 4xx isi (mis. 400, 422) gagal tanpa ulang. Endpoint baca (`check_number`, `status_msg_id`, `report_json`, `qr_status`) diulang maks. 2 kali pada 5xx/timeout |
| Kunci salah, akun atau perangkat bermasalah | 401/402/403, atau 4xx yang isinya menyebut kunci: pesan kembali ke antrean; yang ke-3 beruntun memasang **henti darurat** toko itu (alasan tercatat, pulih hanya manual). Penolakan pemutus (termasuk 404/429) tidak menambah jatah percobaan; yang ke-5 pada pesan yang sama menggagalkannya (`GATE_EXHAUSTED`). `qr_status` yang jelas menyatakan terputus (diperiksa saat ada antrean, jawaban dipakai ulang 10 menit): henti darurat sebelum mengirim |
| Batas laju, alamat salah, bentuk respons tidak cocok | 404/429 mengembalikan pesan ke antrean; itu dan 3 hasil kirim tidak diketahui beruntun menjeda kiriman 15 menit (per proses) |
| Risiko blokir | `check_number` sebelum kirim (hanya "tidak terdaftar" yang jelas yang menghentikan), jeda acak 3-8 detik antar kiriman di live, batas frekuensi dan jam kirim yang sudah ada |
| Pesan mode `simulation` | Ditahan dengan kode `SIMULATION_ONLY` oleh adaptor nyata. Pesan alur, Peta Produk dan pascapembelian dibuat bermode `simulation` kecuali saklar "Kirim nyata" alur itu menyala (bawaan mati, lihat §6). Selain itu yang bisa terkirim: broadcast `internal_test` dan `production` |
| Webhook tanpa tanda tangan | `POST /api/webhooks/woowa/<token>`: token aktif + sebelumnya (waktu-konstan; di live token lemah ditolak), maks. 64 KB, token salah dibatasi 120/menit per alamat, demo 404. Token terikat satu toko (`WOOWA_WEBHOOK_STORE` = kode toko): balasan kontak dikenal dicatat dan memicu `message.replied` hanya di toko itu; kosong = balasan diabaikan. STOP memblokir nomor di semua toko (juga nomor tak dikenal) dan tidak pernah dilewati cek ulangan. Kontak tidak pernah dibuat. Yang disimpan hanya bentuk payload (`woowa_inbound`, migrasi 1030) |
| Tidak ada callback status | `reconcile.ts`: `status_msg_id` untuk pesan `accepted` (20 per putaran, ulang 30 menit, maks. 48 jam) dan `report_json` kemarin sekali sehari. Hanya kata persis `delivered`/`sampai`/`read`/`dibaca` yang mengubah status |
| Gambar/berkas | Belum dibangun: antarmuka kirim saat ini teks saja |

### Risiko yang diterima

- **R-23, token webhook bocor:** pemegang token bisa mengirim `STOP` palsu dan memblokir nomor mana pun. Tindakan: ganti token (`eksekusi/OPERASI.md` §12). Belum ada fitur buka blokir di aplikasi; nomor yang terlanjur diblokir hanya bisa dibuka pemilik teknis di basis data (baris `message_blocks` dan persetujuan baru di `consent_log`), setelah orangnya terbukti memang tidak meminta berhenti.
- **Pesan `unknown`** (diselesaikan Agen AA). WooWa tidak mengenal kunci idempotensi, jadi hasil yang hilang tidak bisa dicari. Jalan keluarnya: (a) bila respons kirim menyebut `msg_id` walau tidak bisa dipercaya, `msg_id` disimpan dan `status_msg_id`/`report_json` dapat menyelesaikannya otomatis (hanya bukti sampai/dibaca); (b) pemilik memutuskan "terkirim (bukti)" atau "tidak terkirim" di Broadcast, panel "Pesan belum pasti"; (c) saat pemulihan, pemilik boleh memilih melanjutkan dan menandainya tidak pasti. Tidak ada kirim ulang otomatis. Timeout murni tanpa `msg_id` tetap butuh pemeriksaan manusia di WhatsApp pengirim.

## 6. Bukti yang masih dibutuhkan (pemilik atau Hermes, setelah subdomain ada)

Pesan alur, after-sales, Peta Produk dan pascapembelian dibuat bermode `simulation` selama saklar "Kirim nyata" alurnya mati (bawaan). Pemilik menyalakannya per alur di Pengaturan (urutan di `eksekusi/OPERASI.md` §12). Saklar hanya bisa dinyalakan di `APP_MODE=live` dengan pengiriman terbuka, adaptor nyata siap, dan satu uji internal yang berhasil untuk alur itu.

**Pesan bertautan belum bisa dikirim nyata.** Tautan bayar, lanjut checkout dan halaman produk di alur masih tautan contoh (`contoh.test`); di mode nyata tautan itu dikosongkan sehingga pesannya diblokir `LINK_INVALID`. Berlaku untuk template `pengingat_bayar`, `checkout_pulih`, `tawaran_upsell`, `tawaran_cross_sell`. Format tautan Scalev perlu divalidasi dan dipasang dulu. Broadcast tidak terkena (tautannya diisi pembuat draf).

Tempel contoh (tanpa kunci) ke `app/fase0-mentah/woowa/` (di-gitignore) dengan nama `send*.json`, `check*.json`, `status*.json`, `report*.json`, `webhook*.json`, lalu jalankan `npm run woowa:cek-kontrak` di `app/`. Hasil "TIDAK" berarti pengurai di `parse.ts` harus disesuaikan.

1. Respons `async_send_message` ke nomor internal (bentuk dan letak `msg_id`). Bila tidak memuat `msg_id`, semua kiriman akan berstatus `unknown`.
2. Payload webhook pesan masuk nyata (nama field pengirim, teks, ID; apakah JSON).
3. Respons `check_number` untuk nomor terdaftar dan tidak terdaftar, `status_msg_id` pesan dibaca, `report_json`, `qr_status` saat perangkat terputus (cek sesi saat ini hanya melihat panggilan berhasil).
4. Konfirmasi layanan yang dipakai (Server/Extension/Android) dan batas kirim paket Eco.
5. Host `notifapi.com` diizinkan di jaringan VPS.
6. Respons saat kunci sengaja salah. Bila WooWa menjawab 200 dengan teks galat (bukan 401/403), pemutus kunci tidak bekerja: pesan menjadi `unknown` 3 per 15 menit. Sesuaikan `notifapi.ts` sebelum kirim nyata.

## 7. Pemeriksaan ulang 23 Des 2026

Pemilik mengirim `https://api.woo-wa.com/#endpoint-1-send-message`. Halaman itu hanya penampil yang memuat `./collection.json`, jadi isinya sama dengan koleksi yang dibaca 22 Des. Koleksi diunduh ulang: 43.251 byte, sha256 `040fb5a4e8e7ebfe75ed173babe32e3844f415cfa8b7bacfaa0c250c8d9bcf6b`, 31 endpoint dalam 6 folder (Send WA, Send WA Group, Contact, Schedule, Device, Webhook). Bila nanti koleksi berubah, bandingkan sha256 ini.

Yang menambah atau mengoreksi catatan di atas:

| Hal | Temuan | Akibat |
|---|---|---|
| Contoh respons | Koleksi memuat **0 contoh respons** untuk seluruh 31 endpoint | Butir 4.1 tetap terbuka; bukti nyata bagian 6 tetap wajib |
| Header `x-output: standard_json` di `/webhook` | Di koleksi header ini **dinonaktifkan** (opsional), bukan wajib seperti tertulis di tabel bagian 3 | Saat memasang webhook, coba tanpa header dulu lalu dengan header; catat bentuk respons keduanya |
| Payload webhook masuk | Contoh penerima PHP membaca `php://input` lalu `json_decode`, jadi isi kiriman berbentuk JSON di body POST. Nama field tetap tidak disebut | Pengurai `parse.ts` sudah menerima JSON; nama field pengirim/teks/ID tetap menunggu contoh nyata (bagian 6 butir 2) |
| `send_message` vs `async_send_message` | Parameter sama (`phone_no`, `key`, `message`); perbedaan perilaku tidak dijelaskan | Adaptor memakai `async_send_message`. Pastikan saat uji pertama mana yang mengembalikan `msg_id` |
| `logout`, `generate_qr`, `generate_qr_link`, `get_key` | Ada di folder Device. `logout` memutus perangkat WhatsApp; `get_key` memakai lisensi + email | Adaptor (`app/src/server/woowa/notifapi.ts`) hanya memanggil `check_number`, `async_send_message`, `status_msg_id`, `report_json`, `qr_status`. Jangan pernah menambah `logout`/`generate_qr` ke aplikasi; kunci diambil pemilik dari dashboard |

Catatan keamanan: koleksi publik WooWa memuat header `Authorization: Basic` contoh pada `get_key`. Itu milik WooWa, tidak dipakai aplikasi dan tidak disalin ke repo.
