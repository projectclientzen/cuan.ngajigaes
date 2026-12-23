## Hasil

### T0 · cek5.list
`/etc/ngajigaes/cek5.list` dibuat (5 host, tanpa host), chmod 600.

### T1 · Rilis ke cf3e732
**RINGKASAN rilis**: `BERHASIL`
- hash: `0b21220` -> `cf3e732`
- backup: selesai
- health: ok
- migrasi: applied 50, pending 0, baru: tidak ada
- cek5 sebelum: 307 307 200 307 307
- cek5 sesudah: 307 307 200 307 307 (sama)
- kontainer: app backup db migrate(0) roles(0) worker worker-crm worker-woowa running, migrate/roles exited(0)

Catatan: pohon produksi sempat ter-reposisi ke branch kinerja T3 (membuat working tree kehilangan `docker-compose.production.yml`); dikembalikan ke image ter-deploy `0b21220` lalu rilis. Tidak mengubah kontainer berjalan.

### T2 · Batas egress R-59 (README 8c)
- Syarat: compose v5.5.0 (≥2.24), node v22.24.0 (≥22.21), rilis script memuat batas-egress. Terpenuhi.
- Backup manual: selesai 16 dtk. `$EG down && $EG up -d` (tanpa -v). `proksi-keluar` running (`Up`), app healthy, jaringan `edge/egress/backend` dibuat ulang.
- Periksa 8c (tiga baris, LULUS): `app`, `worker`, `backup` semuanya `404` (api.scalev.com diblokir -> 404 by proksi) `GAGAL GAGAL`.
  - Kata jelas: tiap baris = `<kode HTTP> GAGAL GAGAL`.
- `/masuk` `200` (nginx host masih menjangkau app).
- Proksi menolak: `registry.npmjs.org:443`, `example.com:443` ("tolak" di log = ada yang coba keluar ke host lain).
- cek5 sebelum: 307 307 200 307 301; sesudah: 307 307 200 307 301.

### T3 · Matikan staging
- `docker compose ... stop` (bukan down -v), volume tetap.
- Semua container `Exited`; `app/worker/*` 143, `db/migrate` 0.
- Port 3120 TIDAK menjawab.
- cek5 tetap: 307 307 200 307 301.
- Produksi health `ok`.

### T4 · Hapus kunci age
- `/dev/shm/ng-kunci` SUDAH tidak ada — kunci age telah di-`shred` (dan folder dihapus) di sesi sebelumnya setelah pemilik mengirim 6 karakter terakhir. Tidak ada aksi baru.

### T5 · `cek-produksi.sh`
```
CEK PRODUKSI 2026-12-23T23:37Z
hash: cf3e732 (bersih)
flag env: APP_MODE=live CONNECTORS_ENABLED=true META_SYNC_ENABLED=true WOOWA_SEND_ENABLED=false ALERTS_ENABLED=false META_PURCHASE_VALUE_VALIDATED=true
konektor: SCALEV_API_KEY=set SCALEV_WEBHOOK_SIGNING_SECRET=set META_ACCESS_TOKEN=set META_GRAPH_VERSION=set META_AD_ACCOUNT_IDS=set
rahasia: WOOWA_API_KEY=kosong WOOWA_WEBHOOK_TOKEN=kosong SESSION_SECRET=set MFA_ENCRYPTION_KEY=set IDENTITY_KEY=set
kontainer: app=running/healthy backup=running db=running/healthy migrate=exited(0) proksi-keluar=running roles=exited(0) worker=running worker-crm=running worker-woowa=running
egress: batas-egress terpasang, worker lewat proksi LULUS
health: LULUS
butir 12 (backup tanpa rahasia konektor/aplikasi): 0 LULUS
backup terakhir: 0 jam (batas 26) LULUS
butir 17 (bukan superuser): ngajigaes_app|f ngajigaes_worker|f ; koneksi ngajigaes_app|1 ngajigaes_worker|3 ; LULUS
7 hari: order 73, order lunas 57, baris insight 54
sinkron Meta sukses terakhir: 2026-12-24 06:31 WIB
HASIL: tanpa GAGAL
```

### Baris event webhook Scalev (2 hari)
```
2 | 1 | 2026-12-23 17:02:03+00
```
2 event masuk, 1 tanda tangan valid, terakhir 17:02 UTC. Konektor tetap nyala, WooWa tetap mati.