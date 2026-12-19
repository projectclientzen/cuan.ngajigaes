# Fase 0 · Validasi Scalev dan WooWa dengan sampel tersamar

Panduan untuk pemilik data (MZ). Tujuannya satu: membuktikan bentuk payload Scalev dan WooWa yang NYATA cocok dengan asumsi adaptor, tanpa memberi akun, token atau data pelanggan ke agen atau ke repo.

**Aturan keras**
- Kode di folder `app/scripts/fase0/` hanya membaca berkas lokal. Tidak ada panggilan ke Scalev, WooWa, Meta atau jaringan lain. Tes `tests/unit/fase0.test.ts` gagal bila ada `fetch`, `http`, `net`, `child_process` atau impor klien nyata di sana.
- Ekspor dari dashboard Scalev/WooWa dilakukan MANUAL oleh pemilik. Alat ini tidak menerima token atau API key.
- Sampel mentah (sebelum disamarkan) tidak boleh masuk git, chat atau repo. Folder `fase0-mentah/`, `fase0-samar/` dan berkas `.fase0-salt` sudah diabaikan git.
- Sampel di `app/tests/fixtures/fase0/` SINTETIS (bertanda `_meta.sintetis: true`). Hasilnya selalu berlabel LATIHAN dan bukan bukti Fase 0.
- `WOOWA_SEND_ENABLED`, `CONNECTORS_ENABLED` dan semua bendera kirim/alarm tetap `false`. Fase ini tidak mengirim pesan apa pun.

## 1. Apa yang perlu diekspor pemilik

Letakkan di `app/fase0-mentah/scalev/` dan `app/fase0-mentah/woowa/`, satu peristiwa per berkas `.json`. Isi mentah persis seperti diterima. Header boleh ditulis di `_meta.headers` (lihat bentuk pembungkus di bagian 3).

**Scalev** (dari log webhook dashboard, atau tangkapan dari penerima uji milik sendiri)

| Jenis | Isi | Dipakai untuk |
|---|---|---|
| webhook | 1 order dibuat (`order.created` atau setara) | U01 |
| webhook | 1 pembayaran masuk (paid) dan 1 settled untuk order YANG SAMA | U01 urutan |
| webhook | 1 kiriman ulang event yang sama, atau bukti kebijakan retry Scalev | U01 duplikat |
| webhook | 1 refund terkonfirmasi, 1 order dihapus/dibatalkan | refund dan status |
| webhook | 1 `checkout_intent.*` bila tersedia, dan event lain yang dikirim Scalev | kelas event tak dikenal |
| webhook header | header tanda tangan satu webhook (nama dan nilai) | bentuk tanda tangan |
| api_order | respons detail untuk order yang SAMA dengan webhook di atas | U17 pemulihan |
| api_list | respons daftar order (satu halaman, ada kursor bila halaman berikutnya ada) | U16 menyusul setelah putus |

Sertakan juga catatan: apakah payload memuat UTM dan waktu klik (dibutuhkan atribusi, RENCANA-AKTIVASI Fase 0 langkah 3).

**WooWa** (dari dokumentasi resmi dan sesi uji milik sendiri dengan SATU nomor uji milik pemilik)

| Jenis | Isi | Dipakai untuk |
|---|---|---|
| kirim | respons saat pesan diterima | U03 |
| kirim | respons saat ditolak: nomor salah, batas laju (429), galat server (5xx) | U03 |
| status | respons pencarian status untuk pesan terkirim, dan respons "tidak ditemukan" | U22 |
| webhook | callback status: diterima, sampai, dibaca, gagal | U22 |
| webhook | callback yang sama terkirim dua kali, bila WooWa melakukannya | U22 duplikat |
| webhook | balasan masuk bertuliskan `STOP` dari nomor uji (tulis nomornya dalam dua format) | U04 |
| webhook header | header tanda tangan satu callback. Bila WooWa tidak menandatangani, catat itu | tanda tangan |

Pertanyaan tertulis untuk WooWa (jawaban tidak bisa diambil dari sampel; simpan jawabannya):
1. Apakah kirim idempoten bila permintaan diulang dengan referensi yang sama?
2. Adakah pencarian pesan berdasarkan referensi buatan kita? Bila ya, apakah "tidak ditemukan" berarti pasti belum diterima?
3. Berapa lama callback dikirim ulang, dan apakah kunci event tetap sama pada pengiriman ulang?

Jawaban ditulis di `_meta.bukti_idempoten` pada sampel `kirim-timeout.json` (minimal satu kalimat dengan tanggal dan sumber).

## 2. Samarkan SEBELUM berbagi

Jalankan di mesin pemilik, dari folder `app/`:

    npm run fase0:samarkan -- --masuk fase0-mentah/scalev --keluar fase0-samar/scalev --sumber scalev
    npm run fase0:samarkan -- --masuk fase0-mentah/woowa  --keluar fase0-samar/woowa  --sumber woowa

Yang disamarkan: nama, nomor telepon, email, alamat, ID pelanggan/kontak, token, rahasia, tanda tangan dan teks bebas (catatan, isi pesan). Yang dipertahankan: nominal, ID order/event/pembayaran, waktu, status, nama bidang. Kata `STOP` tetap terbaca karena itu yang diuji. Nama produk di bawah `items` tetap.

Sifat penyamaran:
- Deterministik: nilai yang sama (satu nomor di tiga event) menghasilkan samaran yang sama di semua berkas, jadi pencocokan lintas berkas tetap bermakna.
- Mempertahankan bentuk: nomor tetap berbentuk nomor Indonesia dalam format yang sama, tanda tangan heksadesimal tetap heksadesimal dengan panjang yang sama, awalan `Bearer ` tetap.
- Garam rahasia: dibuat otomatis di `app/.fase0-salt` (mode 0600). JANGAN bagikan garam. Orang yang memegang garam dan hasilnya bisa menebak ulang nomor lewat brute force. Garam lain bisa diberikan dengan `--salt` atau env `FASE0_SALT`.
- Alat memeriksa hasilnya sendiri: bila nilai asli, email, nomor, JWT atau string mirip token masih ada di keluaran, berkas itu TIDAK ditulis dan kode keluar 1.
- Konsol tidak pernah mencetak nilai asli. Baris `PERIKSA` menandai teks panjang di bidang yang tidak dikenali: buka berkasnya dan baca.

Sebelum dibagikan: buka 2 sampai 3 berkas hasil dengan mata sendiri. Pemeriksaan otomatis berbasis nama bidang dan pola, bukan jaminan. Nama berkas juga ikut: jangan menamai berkas dengan nama pelanggan.

Untuk dibagikan ke agen: salin hasil samaran yang sudah Anda baca ke folder di luar git (mis. `app/fase0-samar/`) atau ke `app/tests/fixtures/fase0/<sumber>-nyata/` HANYA setelah Anda yakin bersih. Bila ragu, jangan.

## 3. Bentuk berkas sampel

Isi mentah boleh langsung dipakai (jenis dikenali dari bentuknya), atau dibungkus agar header dan status HTTP ikut terbaca:

    {
      "_meta": {
        "sumber": "scalev",
        "jenis": "webhook",
        "http_status": 200,
        "headers": { "x-scalev-hmac-sha256": "..." },
        "catatan": "teks bebas tanpa data pelanggan"
      },
      "body": { ...isi persis dari sumber... }
    }

`jenis` salah satu dari: `webhook`, `api_order`, `api_list` (Scalev); `kirim`, `status`, `webhook` (WooWa). Untuk timeout WooWa: `"timeout": true` dan `body: {}`.

WooWa belum punya adaptor nyata di kode, jadi jalur bidang dipetakan lewat `pemetaan.json` di folder sampel bila nama bidang WooWa berbeda dari bawaan:

    {
      "kirim":   { "providerRef": "result.messageId", "kode": "error.code" },
      "status":  { "state": "data.state" },
      "webhook": { "eventKey": "id", "kind": "type", "occurredAt": "timestamp", "from": "sender", "teks": "body" },
      "nilaiStatus": { "sampai": "delivered", "terbaca": "read" }
    }

Nilai `nilaiStatus` harus salah satu: `accepted`, `delivered`, `read`, `replied`, `failed`, `inbound`. Pemetaan ini dasar adaptor WooWa yang nanti ditulis (RENCANA-AKTIVASI Fase 0, WooWa langkah 2).

## 4. Jalankan pencocokan

    npm run fase0:cocokkan -- --sumber scalev --masuk fase0-samar/scalev
    npm run fase0:cocokkan -- --sumber woowa  --masuk fase0-samar/woowa
    # opsi: --json (keluaran mesin), --ketat (kriteria belum terbukti ikut menggagalkan)

Kode keluar: 0 tidak ada selisih, 1 ada selisih kontrak (atau, dengan `--ketat`, ada kriteria belum terbukti), 2 masukan salah.

Laporan berisi:
- **GAGAL**: bidang wajib hilang, tipe berbeda, status tak dikenal (termasuk yang diam-diam dijadikan `pending` oleh adaptor), uang pecahan/negatif/mata uang bukan IDR, teks `n.000` yang ambigu, waktu tanpa zona atau epoch, `unique_id` sama berisi payload beda, paid setelah settled, nilai webhook dan API berbeda, header tanda tangan tidak sesuai skema.
- **PERIKSA**: event dikenali tetapi tidak diproses, zona waktu campur, `retryable` hanya ditebak dari status HTTP.
- **INFO**: bidang tambahan yang tidak dibaca adaptor (mis. ongkir, diskon), kosakata status yang terlihat, offset waktu, bidang UTM.
- **Kriteria lulus** per ID uji, dan vonis.

Laporan hanya mencetak nama bidang, nama event dan kosakata status. Bukan nama, nomor, alamat atau nominal.

## 5. Kriteria lulus

Fase 0 untuk satu sumber dinyatakan lulus bila: (a) tidak ada GAGAL, (b) semua kriteria di bawah berstatus LULUS (jalankan dengan `--ketat` agar kode keluar 0 hanya bila itu terpenuhi), (c) sampel TIDAK bertanda sintetis, (d) setiap selisih yang ditemukan sudah diputuskan: adaptor diubah, atau pemetaan diubah, dengan tes baru.

**Scalev**

| ID | Uji | Terbukti bila |
|---|---|---|
| S1 | U01 | Semua webhook sampel terbaca adaptor tanpa selisih bidang, tipe, status, uang atau waktu |
| S2 | U01 | Ada order dengan event paid dan settled yang waktunya berurutan |
| S3 | U01 | Ada `unique_id` yang muncul ulang dengan isi identik (kiriman ulang), dan tidak ada `unique_id` yang sama berisi payload beda |
| S4 | U15 | Semua event sampel termasuk kelas yang diproses. Beban 100 event dalam 10 detik dan isolasi antartoko dibuktikan lokal (`npm run scalev:replay`, tes integrasi) dan diulang di staging |
| S5 | U16 | Daftar order memuat `order_id`, `updated_at` ber-zona dan `next_cursor` |
| S6 | U17 | Respons order API terbaca adaptor dan nilainya sama dengan webhook untuk order yang sama |
| S7 | U01 | Header tanda tangan berbentuk HMAC-SHA256 sesuai skema (nama, base64/hex, awalan) |

Nilai tanda tangan tidak bisa diverifikasi dari sampel tersamar: isinya sudah berubah. Verifikasi nilai butuh byte mentah persis dan rahasia asli. Lakukan satu kali, di mesin pemilik, pada satu event; rahasia tidak boleh masuk repo atau chat.

**WooWa**

| ID | Uji | Terbukti bila |
|---|---|---|
| W1 | U03 | Respons kirim bisa dipetakan: diterima (ada id pesan), ditolak tetap, ditolak bisa diulang. Respons sukses tanpa id pesan = gagal |
| W2 | U05 | Respons ambigu tidak ada, dan jawaban tertulis WooWa soal idempotensi/pencarian tercatat di `_meta.bukti_idempoten` |
| W3 | U22 | Status ∈ accepted/delivered/read/replied/failed, ada id pesan, dan ada contoh "tidak ditemukan" |
| W4 | U22 | Callback punya kunci unik, jenis yang dipetakan, id pesan dan waktu ISO ber-zona; callback ganda berisi sama |
| W5 | U04 | Balasan `STOP` terbaca dan nomor pengirim bisa dinormalisasi (dua format = satu penerima) |
| W6 | U22 | Header tanda tangan berbentuk HMAC-SHA256 hex/base64. Bila WooWa tidak menandatangani, webhook publik tidak boleh dibuka tanpa pengganti (rahasia di URL, daftar IP) |

Yang tidak bisa dibuktikan dari sampel dan harus dijawab WooWa: idempotensi kirim, pencarian status berdasarkan kunci kita, perilaku timeout nyata. Sebelum jawabannya ada, `authoritativeLookup` tetap `false` dan tidak ada kirim ulang buta.

## 6. Setelah lulus

1. Tulis hasil dan tanggal di `eksekusi/UJI.md` (pemilik dokumen itu yang mengubah; alat ini tidak menyentuhnya). Bukti yang boleh disimpan: laporan `--json` dan sampel TERSAMAR yang sudah dibaca manusia.
2. Selisih yang ditemukan menjadi tugas tersendiri: ubah `src/server/scalev/payload.ts` (pemetaan ada di satu berkas) atau tulis adaptor WooWa, lengkap dengan tes yang memakai sampel tersamar.
3. Ulangi di staging dengan event nyata (RENCANA-AKTIVASI Fase 1 dan 2). Fase 0 hanya membuktikan bentuk, bukan beban atau pengiriman nyata.

## Temuan alat pada adaptor saat ini (belum diubah)

- Adaptor menerima teks uang `"150.000"` sebagai 150. Bila Scalev memakai pemisah ribuan gaya Indonesia, nilainya salah 1000 kali. Pencocok menandainya `UANG_AMBIGU`. Adaptor belum diubah; putuskan setelah format uang nyata terlihat.
- Pemetaan status baris pembayaran dan refund diam-diam menjadikan status tak dikenal sebagai `pending`. Pencocok menandainya `STATUS_TAK_DIKENAL` dengan catatan DIAM-DIAM.
