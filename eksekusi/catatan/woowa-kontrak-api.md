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

## 5. Akibat untuk desain aplikasi

| Temuan | Keputusan usulan |
|---|---|
| Kunci di body JSON | Jangan pernah mencatat body permintaan/respons mentah ke log; samarkan field `key`. Kunci tetap lewat `secret_ref` di env server |
| Webhook tanpa tanda tangan | URL webhook memakai token acak panjang di path (mis. `/api/webhooks/woowa/<token>`), token disimpan sebagai secret dan bisa dirotasi. Payload divalidasi ketat (zod), nomor harus cocok kontak yang dikenal, ukuran dibatasi, rate limit per IP. Event yang memicu aksi besar (STOP, balasan) tetap tercatat dengan sumber "webhook tanpa tanda tangan" |
| Tidak ada callback status | Worker menarik `status_msg_id` untuk pesan terkirim (berkala, terbatas), plus `report_json` harian untuk rekonsiliasi |
| Otomasi tidak resmi | Risiko nomor diblokir WhatsApp. Pertahankan batas frekuensi yang ada (1 otomatis/24 jam, 2 promosi/7 hari, jam 09.00–18.00), jeda acak antar kiriman, `check_number` sebelum kirim, dan tombol henti. Pertimbangkan nomor khusus otomasi, bukan nomor CS utama |
| Tidak ada sandbox | Uji nyata pertama hanya ke nomor internal berizin (PRD 11), satu per satu |

## 6. Bukti yang masih dibutuhkan (pemilik atau Hermes, setelah subdomain ada)

1. Satu respons nyata `send_message`/`async_send_message` ke nomor internal (tanpa kunci) untuk memastikan bentuk respons dan `msg_id`.
2. Satu payload webhook pesan masuk nyata dari nomor internal, disamarkan, untuk kontrak zod.
3. Konfirmasi layanan yang dipakai (Server/Extension/Android) dan batas kirim paket Eco.
4. Host `notifapi.com` perlu diizinkan di jaringan VPS (dan di environment cloud bila agen menguji kontrak).
