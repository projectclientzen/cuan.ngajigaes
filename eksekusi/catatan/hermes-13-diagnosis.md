# Hermes 13 · Diagnosis alarm backup (hanya baca)

Jangan mengubah apa pun. `$DC` dan `$DCO` dari README-produksi.

1. `$DC exec -T worker sh -c 'id; ls -ld /var/backups/ngajigaes; ls /var/backups/ngajigaes | tail -3'`
2. `$DCO ps backup; $DCO logs --since 30h backup 2>&1 | tail -15`
3. `ls -ld /var/lib/docker/volumes/*backup*/_data 2>/dev/null; date`
4. Apa yang dijalankan di VPS pada 29 Des antara 08.30 dan 09.30 WIB (rilis Hermes 12, pembersihan arsip, atau lainnya)?

Laporan ke pemilik, maksimal 12 baris: keluaran 1 sampai 3 apa adanya (tanpa rahasia) dan jawaban 4. Tanpa push branch.
