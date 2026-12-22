# Agen P · sisa QC (22 Des 2026), branch `agen/qc-sisa`

- **P1 HSTS satu sumber**: `proxy_hide_header` (dua config nginx, level server 443) dan `header_down -Strict-Transport-Security` (kedua Caddyfile). `nginx -t` dan `caddy validate` lulus. Uji perilaku dengan upstream tiruan: 1 header (nginx: halaman, SSE, webhook; Caddy: halaman, SSE); kontrol tanpa direktif: 2 header. `bukti-proksi.sh` menghitung header dan keluar gagal bila bukan 1; skrip hanya lolos `bash -n`, latihan penuh tidak dijalankan.
- **P2 ID fixture**: order_id (awalan tanggal dipertahankan), customer.id, orderlines id, variant dan `next_cursor` (memuat UUID order asli) diganti sintetis. Uang, status, waktu tetap. Riwayat Git masih memuat nilai asli. Tes baru di `fase0.test.ts`.
- **P3 KESIAPAN.md**: header, bagian 1, 2, 5, 6. Di bagian 3 butir 5 tidak disentuh. Tabel ringkasan di akhir UJI.md dan tabel "Pemeriksaan eksternal" di STATUS.md masih usang (di luar lingkup).
