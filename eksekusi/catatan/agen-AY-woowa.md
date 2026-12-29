# Agen AY · Pengurai payload webhook WooWa (29 Des 2026)

## Sumber yang dibaca (hanya halaman dokumentasi, tanpa panggilan API, tanpa kunci)

| URL | Isi soal payload webhook |
|---|---|
| https://api.woo-wa.com/collection.json (sha256 `040fb5a4…9bcf6b`, sama dengan pembacaan 23 Des) | Folder Webhook hanya memuat `set`/`get`/`unset` dan contoh `listen.php` yang membaca `php://input` lalu `json_decode`. Tidak ada nama field. 0 contoh respons |
| https://woo-wa.com/tutorial-integrasi-webhook-woowa-eco/ | Cara memasang `listen.php`. Tidak ada nama field |
| https://woo-wa.com/cara-menggunakan-bot-di-woowa-eco/ | Bot kata kunci. Tidak ada payload |
| https://woo-wa.com/api-documentation/ dan `/cara-integrasi-woowandroid-dengan-webhook-woowandroid-v2/` | Tertahan verifikasi anti-bot, tidak dibaca (tidak diakali) |

Pencarian web untuk nama field (`contact_name`, `scan_number`, `group_flag`) tidak menemukan dokumen WooWa.

**Kesimpulan: bidang nomor pengirim BELUM TERBUKTI.** Tidak ada dokumen yang menyebutnya.

## Bentuk dari produksi (fase 4a, hanya jalur kunci)

1. Pesan: `contact_name, direction, group_flag, message, message_type, my_number, sender_name, quote_from, quote_message, media, filename, hour, keyword, scan_number`.
2. Callback status pesan keluar: `type, results.ack.{id,ack,serialized}, results.apiKey`.

## Aturan pengurai (`app/src/server/woowa/parse.ts`)

- `results.ack` objek tanpa `message` = outcome `ack` (migrasi 1270). Tidak ada nilainya yang dibaca.
- Pengirim: field lama (`from`, `phone_no`, dst.), lalu `contact_name` hanya bila isinya nomor seluler. Nilai yang sama dengan `my_number` dilewati.
- Tidak dipakai: `sender_name` (diisi pengirim, bisa dipalsukan), `scan_number`, `quote_from`, `keyword`.
- Grup: `group_flag` = 1/true/yes/group/grup. Keluar: `direction` = out/outgoing/outbound/outbox/sent/keluar. **Nilai asli keduanya belum terbukti.**
- STOP dibaca dari `message`.
- `apiKey`: yang tersimpan hanya `«teks:n»`. Kunci event adalah hash isi mentah.

## Yang masih harus dibuktikan (setelah rilis)

Baris lama di `woowa_inbound` sudah tersamar tanpa penanda nomor, jadi butuh event baru. Kirim 1 WA dari nomor cadangan yang **tidak tersimpan** di ponsel nomor utama, lalu:

```sh
$UP exec -T worker npm run --silent woowa:bentuk -- --hari 1
```

| Lihat | Arti |
|---|---|
| Field bertanda `«nomor:n»` (selain `my_number`) | Kandidat nomor pengirim. `«nomor-sendiri»` = nomor perangkat, bukan pengirim |
| Hanya `contact_name` = `«nomor:n»` | Sudah dikenali pengurai |
| Nomor ada di field lain | Tambahkan field itu ke daftar `senders` |
| Tidak ada `«nomor:n»` selain nomor sendiri | Payload tidak membawa nomor pengirim; STOP dan balasan tidak bisa otomatis, tanyakan WooWa |
| Nilai `direction`, `group_flag`, `message_type` | Cocokkan dengan aturan di atas; kirim juga 1 pesan keluar manual dan 1 pesan grup |

**Celah yang diketahui:** bila pengirim sudah tersimpan sebagai kontak di ponsel, `contact_name` diduga berisi nama, sehingga balasan dan STOP menjadi `unrecognized` sampai field nomor terbukti. Selama itu cek STOP secara manual di WhatsApp. Pengiriman aplikasi masih mati.
