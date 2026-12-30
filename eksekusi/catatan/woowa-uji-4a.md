# WooWa: uji internal 4a (kirim nyata pertama) dan input per alur

Ditulis 30 Des 2026 dari kode dan `https://api.woo-wa.com/collection.json`. Belum pernah dijalankan. Belum ada satu pun kiriman nyata.

> **Peringatan.** Otomasi WhatsApp tidak resmi: nomor bisa diblokir. Nomor yang tersambung adalah nomor utama FU. Jalankan hanya dengan izin tertulis pemilik, ke nomor tim sendiri.

## 1. Kontrak API: apa yang terbukti

Koleksi dibaca ulang: 43.251 byte, sha256 `040fb5a4…9bcf6b` (tidak berubah sejak 23 Des). Basis `https://notifapi.com`, semua body JSON, kunci di field `key`.

| Endpoint | Metode | Body di dokumen | Body di `notifapi.ts` |
|---|---|---|---|
| `/check_number` | POST | `phone_no`, `key` | sama |
| `/async_send_message` | POST | `phone_no`, `key`, `message` | sama |
| `/status_msg_id` | POST | `key`, `msg_id` | sama |
| `/report_json` | POST | `key`, `time_choose` | sama |
| `/qr_status` | POST | `key` | sama |

Selisih permintaan: **tidak ada**.

Dokumen memuat **0 contoh respons** dan tidak menyebut callback ack. Jadi semua ini **belum terbukti, dibuktikan di uji 4a**:

| Hal | Perilaku aplikasi sekarang |
|---|---|
| Bentuk respons sukses kirim dan nama field ID pesan | Sukses hanya bila ada `msg_id`, `msgid`, `msgId`, `message_id` atau `messageId` tanpa tanda gagal. Selain itu `unknown` |
| Bentuk respons gagal | 4xx/5xx menurut status HTTP; `success:false`, `status:error` atau `error` terisi = tidak dipercaya |
| Respons `check_number`, `status_msg_id`, `report_json`, `qr_status` | Hanya jawaban yang jelas yang dipakai (`parse.ts`) |
| `results.ack.id` atau `serialized` sama dengan `msg_id` | Cocok hanya bila persis sama |
| Arti angka `results.ack.ack` | Lihat pemetaan di bawah |

### Pemetaan ack (belum terbukti)

| `ack` | Status | Alasan |
|---|---|---|
| 1, 2 | Diterima penyedia | |
| 3 | Sampai | |
| 4, 5 | Dibaca | |
| 0, negatif, lain | diabaikan | tidak pernah menandai gagal |

Dua konvensi otomasi WhatsApp yang lazim bergeser satu angka. Tiap angka diambil arti terendahnya, jadi status di layar bisa tertinggal satu tingkat, tidak pernah mendahului. Kalau uji 4a menunjukkan 2 = sampai dan 3 = dibaca, ubah satu baris `ACK_KIND` di `app/src/server/woowa/parse.ts`.

Status hanya naik. Ack tanpa pesan cocok tetap `ack` dan ID-nya tidak disimpan. `apiKey` tidak dibaca. Hanya pesan toko `WOOWA_WEBHOOK_STORE`. Ack yang tiba sebelum `msg_id` tersimpan dilewati; ack berikutnya atau `status_msg_id` menyusul.

## 2. Syarat sebelum mulai

- [ ] Izin tertulis pemilik untuk kirim ke nomor tim.
- [ ] Rilis produksi memuat branch `agen/woowa-tahap2`.
- [ ] Fase 4a baca saja sudah jalan (webhook terpasang, `woowa:` = `mode=baca saja LULUS`).
- [ ] **Nomor uji**: nomor tim, bukan kontak pelanggan di aplikasi.
- [ ] **Nomor cadangan**: nomor lain, **tidak tersimpan** di kontak ponsel nomor utama. Nomor ini akan terblokir permanen.
- [ ] Jam 09.00 sampai 18.00 WIB.

## 3. Hermes: nyalakan

Root di server. Jangan cetak atau tempel kunci di chat, log atau laporan.

```sh
cd /srv/ngajigaes-produksi/deploy
F=docker-compose.egress.yml
[ -n "$(docker ps -aq --filter label=com.docker.compose.project=ngajigaes-produksi --filter label=com.docker.compose.service=proksi-keluar)" ] && F=docker-compose.batas-egress.yml
UP="docker compose --env-file env.production --env-file env.ops.production -f docker-compose.production.yml -f $F --profile ops"
PSQL="$UP exec -T db psql -v ON_ERROR_STOP=1 -U ngajigaes -d ngajigaes_prod"

# Harus 0, 0, 0. Selain itu BERHENTI.
$PSQL -Atc "select count(*) from woowa_live_switch where enabled"
$PSQL -Atc "select count(*) from messages where status = 'queued' and mode <> 'simulation'"
$PSQL -Atc "select count(*) from broadcasts where mode = 'production' and status in ('approved','scheduled','running','paused')"

install -d -m 0700 /root/ngajigaes-aktivasi
cp -p env.production /root/ngajigaes-aktivasi/env.production.sebelum-kirim
grep '^CONNECTORS_ENABLED=' env.production        # catat nilainya untuk langkah 6

# Kunci dari dashboard WooWa (menu My WhatsApp, Get Key). Ketik/tempel di prompt tersembunyi.
read -rsp 'WOOWA_API_KEY: ' K; echo
sed -i '/^WOOWA_API_KEY=/d; /^WOOWA_SEND_ENABLED=/d; /^CONNECTORS_ENABLED=/d' env.production
[ -z "$(tail -c1 env.production)" ] || echo >> env.production
printf 'WOOWA_API_KEY=%s\nWOOWA_SEND_ENABLED=true\nCONNECTORS_ENABLED=true\n' "${K:?}" >> env.production; unset K
stat -c '%a' env.production                       # 600
```

Jalan keluar ke `notifapi.com`:

- `F=docker-compose.egress.yml`: tidak perlu apa-apa lagi.
- `F=docker-compose.batas-egress.yml`: tambahkan `notifapi.com` ke `EGRESS_HOSTS_TAMBAHAN` di `env.ops.production` (pertahankan host lain). Tombol uji jalan di `app`; `worker-woowa` sudah punya jalur sendiri ke `notifapi.com` (KEAMANAN R-78).

```sh
$UP up -d
WOOWA_KIRIM_DIIZINKAN=ya ./scripts/cek-produksi.sh          # "woowa: mode=kirim LULUS"
```

`CONNECTORS_ENABLED=true` juga membuka konektor Scalev dan Meta yang sudah dikonfigurasi.

## 4. Pemilik: uji di aplikasi

1. **Pengaturan > Aturan kirim WhatsApp > Nomor uji internal**: isi nomor uji dan nomor cadangan (satu per baris; isian ini mengganti seluruh daftar). Simpan.
2. **Pengaturan > Kirim nyata per alur**: isi nomor uji, klik **Uji internal** pada **Pascabeli**. **Jangan klik Nyalakan.**
3. Di WhatsApp nomor uji harus masuk pesan `[UJI] Halo Rahma, pembayaran pesanan NG15795 ...`. Tunggu 1 menit, baru buka (tanda baca aktif).
4. Kabari Hermes: jam kirim, jam pesan masuk, jam dibuka, dan teks toast di layar.
5. Jalankan bagian 5.
6. **STOP**: dari nomor cadangan kirim `STOP` ke nomor pengirim. Sesudah Hermes memastikan blokir tercatat, klik **Uji internal** dengan nomor cadangan. Harus **ditolak** ("Uji internal tidak boleh dikirim sekarang ...") dan tidak ada pesan masuk.
7. **Henti darurat**: **Broadcast > Henti darurat**, isi alasan. Lalu klik **Uji internal** dengan nomor uji: harus ditolak, tidak ada pesan masuk. Buka lagi dengan **Pulihkan pengiriman**.

| Hasil langkah 2 | Arti | Tindakan |
|---|---|---|
| "Uji internal terkirim" dan pesan masuk | Field ID pesan dikenali | Lanjut |
| "Uji internal gagal (TIMEOUT_UNKNOWN)" tetapi pesan masuk | Bentuk respons tidak dikenal | Jalankan kueri respons di bagian 5, matikan (bagian 6), kirim hasilnya ke pengembang. Jangan kirim ulang |
| Gagal dengan kode lain (`NOT_ON_WHATSAPP`, `HTTP_401`, `NETWORK`, `TRANSPORT_DOWN`) | Tidak terkirim | Matikan (bagian 6), lapor kodenya |

## 5. Hermes: bukti (tanpa nomor, isi atau kunci)

```sh
# Bentuk respons kirim (nama field, nilai disamarkan)
$PSQL -Atc "select at, after_redacted->>'ok', after_redacted->'bentuk_respons' from audit_log where action = 'woowa.flow_test' order by at desc limit 3"
# Panjang msg_id, untuk dibandingkan dengan panjang id/serialized di ack
$PSQL -Atc "select at, ok, length(provider_ref) from woowa_flow_tests order by at desc limit 3"
# Ack yang masuk: angka, dan field mana yang cocok (uji:id, uji:serialized, pesan:id, pesan:serialized, tidak)
$PSQL -Atc "select received_at, shape->'results'->'ack'->'ack', shape->>'_cocok', shape->'results'->'ack' from woowa_inbound where outcome = 'ack' and received_at > now() - interval '30 minutes' order by received_at"
# Sesudah STOP: lebih dari 0
$PSQL -Atc "select count(*) from message_blocks where source = 'stop_reply_webhook_tanpa_tanda_tangan' and blocked_at > now() - interval '30 minutes'"
```

| Lihat | Arti |
|---|---|
| `uji:id` atau `uji:serialized` | Ack bisa dihubungkan ke pesan. Catat angka sebelum dan sesudah pesan dibuka |
| Semua `tidak`, padahal jamnya cocok | ID ack beda dari `msg_id`. Status sampai/dibaca hanya dari `status_msg_id`. Laporkan panjang keduanya |
| Tidak ada baris ack | WooWa tidak mengirim callback untuk kiriman API, atau webhook mati |

Angka 2/3/4 pada pesan yang belum dan sudah dibuka menentukan pemetaan di bagian 1. Cocokkan dengan centang di ponsel pengirim.

`status_msg_id`, `report_json` dan `qr_status` belum punya contoh nyata. Cara mengumpulkannya: [woowa-kontrak-api.md](woowa-kontrak-api.md) bagian 6 (`npm run woowa:cek-kontrak`).

Uji tombol ini tidak membuat baris pesan, jadi status di layar Broadcast baru teruji di kiriman pertama berikutnya (broadcast mode Uji internal butuh nomor uji yang tercatat sebagai pembeli dengan izin promosi).

## 6. Hermes: matikan lagi (selalu, sesudah uji)

Di shell yang sama:

```sh
cp -p /root/ngajigaes-aktivasi/env.production.sebelum-kirim env.production   # kunci hilang, kirim mati, CONNECTORS kembali
# bila tadi menambah notifapi.com ke EGRESS_HOSTS_TAMBAHAN: hapus lagi
$UP up -d
./scripts/cek-produksi.sh                                                    # "woowa: mode=baca saja LULUS"
$UP exec -T app sh -c 'echo "$WOOWA_SEND_ENABLED,${WOOWA_API_KEY:+ADA}"'     # false,
```

**Mundur darurat** (ada pesan keluar yang tidak diharapkan):

1. Pemilik: **Broadcast > Henti darurat** (paling cepat, tanpa kode authenticator).
2. Hermes: blok di atas.
3. Masih keluar: pemilik logout perangkat dari dashboard WooWa.
4. Kunci bocor: buat ulang di dashboard WooWa.

Blokir STOP pada nomor cadangan tetap ada. Itu memang disengaja.

## 7. Input wajib dari pemilik per alur

Teks template ada di kode (`app/src/domain/pipeline/messages.ts`, `app/src/domain/woowa/templates.ts`), **belum bisa diubah dari layar**. Kirim teks pengganti ke pengembang bila perlu. Saklar "Kirim nyata" semua alur bawaan mati.

Jam kirim bawaan: 09.00 sampai 18.00 WIB. Pesan layanan bisa diubah ke 21.00 di Pengaturan. Tidak pernah antara 21.00 dan 08.00. Batas: 1 pesan otomatis per nomor per 24 jam, 2 promosi per 7 hari.

| Alur | Pemicu dan jeda | Template (variabel) | Jam | Yang harus pemilik isi | Siap kirim nyata? |
|---|---|---|---|---|---|
| Pascabeli | order lunas, langsung | `pascabeli_terima_kasih` ({nama}, {order}) | layanan | setujui teks | Ya |
| Pengingat bayar | order dibuat + 60 menit, masih belum lunas | `pengingat_bayar` ({nama}, {order}, {nominal}, {tautan}) | promosi 09-18 | format tautan bayar Scalev | **Tidak**: diblokir `LINK_INVALID` |
| Pemulihan checkout | checkout terhenti 30 menit, izin promosi | `checkout_pulih` ({nama}, {tautan}) | promosi | format tautan lanjut checkout | **Tidak** |
| Upsell | akses aktif + 2 hari | `tawaran_upsell` ({nama}, {produk}, {tautan}) | promosi | produk asal dan tujuan, tautan produk | **Tidak** |
| Cross-sell | akses aktif + 7 hari | `tawaran_cross_sell` ({nama}, {produk}, {tautan}) | promosi | sama | **Tidak** |
| After-sales e-book | akses aktif: sambutan, cek progres hari 3, testimoni hari 7 | `aftersales_akses`, `aftersales_progres`, `aftersales_testimoni` ({nama}) | layanan | produk, petugas CS, teks | Ya |
| After-sales e-course | sambutan, progres hari 3 dan 10, testimoni hari 14 | sama | layanan | produk, petugas CS, teks | Ya |
| After-sales webinar | H-1 pukul 10.00, 1 jam sebelum, rekaman 2 jam setelah mulai, cabang dari tag hadir | `webinar_pengingat`, `webinar_rekaman`, `aftersales_testimoni` ({nama}) | layanan | produk, tanggal dan jam di editor, kode tag hadir, petugas CS | Ya, lihat catatan |
| Peta Produk (per tema) | order produk asal lunas + `delay_hours` per anak tangga, berlaku `valid_hours` | `tawaran_upsell` / `tawaran_cross_sell` | promosi | produk, jeda, masa berlaku, prioritas, tautan | **Tidak** |
| Broadcast | dijadwalkan manual | `promo_produk` ({nama}, {produk}, {tautan}) atau template tawaran | promosi 09-18 | segmen, produk, tautan https, batas waktu | Ya (tautan diisi di draf; domainnya harus ada di `WOOWA_LINK_HOSTS` pada env server) |

Catatan yang perlu diputuskan sebelum menyalakan:

1. **Pascabeli dan sambutan after-sales lahir pada saat yang sama.** Dengan batas 1 per 24 jam, salah satunya tertunda atau dibatalkan. Centang "Pesan layanan tidak dihitung dalam batas 1 otomatis/24 jam", atau pakai salah satu saja.
2. **Webinar.** Dua pengingat bisa jatuh dalam 24 jam, dan acara sore atau malam membuat pengingat 1 jam lewat dari 18.00. Centang opsi di atas dan setel jam akhir layanan 21.00.
3. Teks webinar tidak memuat tanggal atau tautan ("cek di akun Anda"). Pastikan peserta memang punya akun.
4. Pesan bertautan butuh contoh tautan asli dari Scalev; pemasangannya pekerjaan kode terpisah.
