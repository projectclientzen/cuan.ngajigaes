# Agen AA · WooWa siap kirim (22 Des 2026)

Branch `agen/woowa-siap-kirim`. Semua bawaan aman: tidak ada kiriman nyata tanpa tindakan pemilik. Belum pernah diuji terhadap notifapi.com (hanya server tiruan 127.0.0.1).

## Untuk pemilik

B7 dan B9 tidak perlu diputuskan lewat dokumen lagi: tinggal dipilih di **Pengaturan**. Bawaannya sama dengan aturan lama (B7) dan semua saklar mati (B9). "Jawaban pemilik" di `KEPUTUSAN-B1-B5.md` tidak diisi.

Langkah mengaktifkan: `eksekusi/OPERASI.md` §12.

## Yang dibangun

### 1. Pesan `unknown`
- Respons kirim yang meragukan tetapi menyebut `msg_id`: disimpan, `status_msg_id`/`report_json` bisa menyelesaikannya. Hanya bukti sampai/dibaca.
- Putusan manual: izin `broadcasts.approve` (pemilik + MFA segar), tanpa izin baru karena cakupannya sama. "Terkirim" wajib bukti; alasan wajib; nomor di teks bebas disamarkan; audit `woowa.resolve_unknown` (hasil, status sebelumnya, ada bukti atau tidak, panjang bukti dan alasan; teks bukti dan alasan disimpan di pesan, lihat R-29). `sending` yang berumur lebih dari 10 menit juga bisa diputuskan.
- Pemulihan: `accept_unknown` (eksplisit) menandai `left_unknown`. Status tetap `unknown`, tidak dihitung lagi, tidak diperiksa otomatis, tidak dikirim ulang. `sending` yang masih baru tetap menolak (`STILL_SENDING`).

### 2. B7 jam kirim
- Jenis `layanan` = pesan non-broadcast bertujuan `info` atau `post_purchase`. Sisanya, termasuk pengingat bayar, checkout dan semua broadcast, = `promosi` dengan aturan tetap (09.00-18.00, 1/24 jam, 2 promosi/7 hari).
- Opsi hanya untuk layanan: jam akhir 18/21, keluar dari batas 1/24 jam, maksimal 1-3 pengingat per acara (template `webinar_pengingat`, per token alur).
- Batas mutlak di domain: STOP/opt-out, dan jendela dijepit 08.00-21.00.
- Disimpan per toko (`woowa_policy`). Ubah: `settings.write`.

### 3. B9 saklar "Kirim nyata"
- Kunci: `postpurchase`, `pipeline:<id>`, `theme:<id>`. Bawaan mati. Mode pesan ditentukan **saat diantrekan**.
- Syarat menyalakan: `APP_MODE=live`, flag kirim terbuka, adaptor nyata siap, satu uji internal berhasil untuk alur itu.
- Uji internal memakai template pertama versi aktif, data contoh, awalan `[UJI]`, hanya ke nomor yang tercatat. STOP, henti darurat dan jam kirim berlaku.
- Mematikan mengembalikan antrean alur itu ke `simulation` dalam satu transaksi. Henti darurat tetap menghentikan semua.
- Status tampil di Pipeline, Peta Produk dan Pengaturan.

## Temuan yang perlu ditindaklanjuti

- **Pesan bertautan belum bisa dikirim nyata.** Sebelum perubahan ini, tautan alur adalah `contoh.test`; begitu mode `production` dibuka, pelanggan akan menerima tautan palsu. Sekarang dikosongkan di mode nyata sehingga diblokir `LINK_INVALID`. Akibatnya pengingat bayar, pemulihan checkout, upsell dan cross-sell belum bisa berjalan nyata sampai tautan Scalev divalidasi dan dipasang. Yang bisa: pascabeli dan pesan alur tanpa tautan.
- Saklar tidak mati otomatis saat versi alur diganti; isi baru tidak diuji ulang.
- Broadcast dengan pesan `left_unknown` tetap berstatus berjalan.
- Web dan worker harus sama-sama memuat env WooWa; bila tidak, proses tanpa flag membuat pesan `simulation`.

## Tindak lanjut tinjauan Agen V (KEAMANAN bagian 3d)

- **R-29:** hapus data pelanggan kini mengosongkan `messages.resolution_note`. Audit tidak lagi menyimpan teks bukti dan alasan. Akibatnya alasan hanya ada di baris pesan (bersama `resolved_by`, `resolved_at`) dan ikut hilang saat data dihapus atau pesan dibersihkan retensi.
- **R-30:** saat pesan diklaim untuk dikirim, pesan `production` yang saklar alurnya sudah dimatikan dikembalikan ke `simulation`. Satu pesan yang sedang dalam pengiriman saat saklar dimatikan tetap bisa keluar.
- **R-31:** audit `woowa.policy` mencatat nomor uji lama dan baru, `woowa.flow_test` mencatat tujuan. Bentuknya tersamarkan ditambah 8 karakter kunci HMAC. Nomor yang tercatat sebagai kontak di toko mana pun ditolak (`NUMBER_IS_CONTACT`), saat disimpan dan saat uji. Akibatnya anggota tim yang pernah order dengan nomor itu harus memakai nomor lain.

`KEAMANAN.md` tidak diubah (bukan berkas saya).

## Berkas

- Migrasi `1080_woowa_siap_kirim.sql`.
- Baru: `server/woowa/{live-switch,settings}.ts`; rute `api/v1/woowa/{unresolved,policy,live,live/test,messages/[id]/resolve}`; UI `pengaturan/WoowaPanel.tsx`, `features/woowa/{UnresolvedPanel,RealSendBadge}.tsx`.
- Diubah: domain `woowa/{dispatch,types}.ts`; `server/woowa/*`; `server/crm/{runtime,product-map}.ts`; `server/privacy/erase.ts`; halaman Broadcast, Pipeline, Peta Produk, Pengaturan.
- Peta Produk (area Agen X): hanya satu lencana di `MapView.tsx` dan mode pesan di `server/crm/product-map.ts`. Periksa konflik saat digabung.

## Tes

- Baru: `tests/unit/woowa-siap-kirim.test.ts`, `tests/integration/woowa-siap-kirim.test.ts`, `tests/e2e/p8-woowa-siap-kirim.spec.ts`; tujuh rute baru di `otorisasi-rute.test.ts`.
- Tes lama tidak diubah selain tambahan daftar rute itu.
