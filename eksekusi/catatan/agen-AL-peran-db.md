# Agen AL: pemisahan peran database (R-01)

Cabang `agen/peran-db`. Rancangan dan hak tiap peran: [KEAMANAN.md](../KEAMANAN.md) bagian 3k. Belum dipasang di server mana pun. Langkah di bawah untuk staging; produksi ada di bagian "Produksi".

## Staging yang sudah jalan: naik

Jalankan di `deploy/`. `DC="docker compose --env-file env.staging --env-file env.ops -f docker-compose.staging.yml"`.

1. Catat commit sekarang (untuk mundur): `git rev-parse --short HEAD`. Simpan tag image: `for i in web worker ops; do docker tag ngajigaes-$i:staging ngajigaes-$i:sebelum; done`.
2. Cadangkan: `$DC --profile ops run --rm --no-deps --entrypoint /srv/deploy-scripts/backup-offsite.sh backup`.
3. Ambil kode, lalu tambahkan tiga sandi ke `env.staging`. Nilai tidak tercetak. Jangan hapus baris `DATABASE_URL` lama dulu (dipakai saat mundur; compose baru menimpanya).

   ```sh
   umask 077
   for p in MIGRATE APP WORKER; do
     grep -q "^NG_${p}_DB_PASSWORD=" env.staging || echo "NG_${p}_DB_PASSWORD=$(openssl rand -hex 32)" >> env.staging
   done
   ```
4. Bangun tiga image (`deploy/README.md` bagian 4).
5. Hentikan proses yang memegang koneksi, agar pemindahan kepemilikan tidak menunggu lock: `$DC --profile ops stop app worker worker-crm worker-woowa backup`.
6. Naikkan: `$DC --profile nginx up -d` (atau `--profile caddy`), lalu `$DC --profile ops up -d backup`. Urutan otomatis: `db`, `roles`, `migrate`, web dan worker.
7. Verifikasi:

   ```sh
   $DC ps -a                 # roles dan migrate Exited (0), app healthy
   $DC exec -T db psql -U ngajigaes -d ngajigaes_staging -Atc "select rolname, rolsuper from pg_roles where rolname like 'ngajigaes%' order by 1"
   # harapan: ngajigaes|t (POSTGRES_USER), ngajigaes_app|f, ngajigaes_migrate|f, ngajigaes_worker|f
   $DC exec -T db psql -U ngajigaes -d ngajigaes_staging -Atc "select usename, count(*) from pg_stat_activity where datname = 'ngajigaes_staging' and pid <> pg_backend_pid() group by 1 order by 1"
   # harapan: hanya ngajigaes_app dan ngajigaes_worker
   $DC exec -T worker npm run --silent ops:check
   ```

   Login, buka Ringkasan, lalu periksa `$DC logs app worker worker-crm worker-woowa` bebas `permission denied` dan `statement timeout`.

## DB baru

`./scripts/gen-env-staging.sh` mengisi ketiga sandi. `up` menjalankan urutan yang sama. Seed: `$DC --profile seed run --rm seed` (memakai peran migrasi).

## Mundur

Migrasi 1160 tidak menghapus atau mengubah data. Kembali ke perilaku lama (web superuser):

```sh
git checkout <commit-langkah-1>
NG_TAG=sebelum $DC --profile nginx up -d --no-deps app worker worker-crm worker-woowa proxy
NG_TAG=sebelum $DC --profile ops up -d --no-deps backup
```

`--no-deps` wajib: `migrate` versi lama menolak database yang sudah memuat 1160. Peran, grant dan kepemilikan baru boleh ditinggal; superuser tidak terpengaruh.

## Ganti sandi peran

Ubah `NG_*_DB_PASSWORD` di env, lalu `$DC --profile nginx up -d`. `roles` memasang sandi baru dan layanan yang URL-nya berubah dibuat ulang.

## Produksi

Paket produksi Agen AK sudah digabung ke cabang ini dan memakai peran yang sama: layanan `roles`, URL per peran, tiga sandi di `env.production.example`, gerbang butir 12 baru. Prosedur untuk produksi yang sudah berjalan ada di [deploy/README-produksi.md](../../deploy/README-produksi.md), "Pasang peran DB pada produksi yang SUDAH berjalan".

Diperiksa lokal (PostgreSQL 16, tanpa kontainer): database dimigrasi dan diisi `aktivasi:impor` oleh kode `main-g5fjx8` sebagai superuser mode live, lalu `db:roles`, migrasi 1160, impor dan sandi sementara sebagai `ngajigaes_worker`, web mode live sebagai `ngajigaes_app`, kueri butir 12, `ops:check`, backup sebagai `ngajigaes_app` dan restore `VERIFIKASI LULUS`.

## Yang belum diuji

- Compose belum dijalankan di kontainer (daemon Docker mati di lingkungan ini, image tidak ditarik). Diperiksa: `docker compose config`, tes unit, dan urutan yang sama ditiru di PostgreSQL 16 lokal dengan sandi nyata per peran.
- Unit systemd belum dijalankan.
- Batas 30 detik belum diukur terhadap data produksi. Uji beban kontainer (`latihan/bukti-beban.sh`) masih mengarahkan web ke superuser.
- PostgreSQL selain 16.
