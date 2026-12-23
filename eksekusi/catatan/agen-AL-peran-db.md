# Agen AL: pemisahan peran database (R-01)

Cabang `agen/peran-db`. Rancangan dan hak tiap peran: [KEAMANAN.md](../KEAMANAN.md) bagian 3k. Belum dipasang di server mana pun.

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

## Untuk orchestrator: gabungkan ke paket produksi (Agen AK)

Berkas Agen AK tidak saya ubah. Uji gabung `git merge-tree` antara `agen/peran-db` dan `agen/paket-produksi` bersih pada 23 Des 2026. Yang harus ditambahkan sesudah digabung, sebelum produksi naik:

### `deploy/docker-compose.production.yml`

```yaml
x-tanpa-sandi-db: &tanpa-sandi-db
  POSTGRES_PASSWORD: ""
  NG_MIGRATE_DB_PASSWORD: ""
  NG_APP_DB_PASSWORD: ""
  NG_WORKER_DB_PASSWORD: ""

# x-worker: ganti `environment: *live` menjadi
  environment: &worker-env
    <<: [*live, *tanpa-sandi-db]
    DATABASE_URL: postgres://ngajigaes_worker:${NG_WORKER_DB_PASSWORD:?isi NG_WORKER_DB_PASSWORD di env.production}@db:5432/${POSTGRES_DB:-ngajigaes_prod}

services:
  roles:                      # layanan baru
    <<: *app-env
    image: ngajigaes-worker:${NG_TAG:-produksi}
    build: { context: .., dockerfile: deploy/Dockerfile, target: worker }
    init: true
    restart: "no"
    command: ["npm", "run", "db:roles"]
    environment:
      <<: *live
      ADMIN_DATABASE_URL: postgres://${POSTGRES_USER:-ngajigaes}:${POSTGRES_PASSWORD}@db:5432/${POSTGRES_DB:-ngajigaes_prod}
      NG_MIGRATE_DB_PASSWORD: ${NG_MIGRATE_DB_PASSWORD:?isi NG_MIGRATE_DB_PASSWORD di env.production}
      NG_APP_DB_PASSWORD: ${NG_APP_DB_PASSWORD:?isi NG_APP_DB_PASSWORD di env.production}
      NG_WORKER_DB_PASSWORD: ${NG_WORKER_DB_PASSWORD:?isi NG_WORKER_DB_PASSWORD di env.production}
    networks: [backend]
    depends_on:
      db: { condition: service_healthy }

  migrate:                    # ganti environment dan depends_on
    environment:
      <<: [*live, *tanpa-sandi-db]
      MIGRATE_DATABASE_URL: postgres://ngajigaes_migrate:${NG_MIGRATE_DB_PASSWORD}@db:5432/${POSTGRES_DB:-ngajigaes_prod}
    depends_on:
      roles: { condition: service_completed_successfully }

  app:                        # ganti environment
    environment:
      <<: [*live, *tanpa-sandi-db]
      DATABASE_URL: postgres://ngajigaes_app:${NG_APP_DB_PASSWORD:?isi NG_APP_DB_PASSWORD di env.production}@db:5432/${POSTGRES_DB:-ngajigaes_prod}

  worker:                     # ganti environment (worker-crm dan worker-woowa mewarisi x-worker)
    environment:
      <<: *worker-env
      OPS_BACKUP_DIR: /var/backups/ngajigaes

  backup:                     # ganti environment
    environment:
      <<: [*live, *tanpa-sandi-db]
      DATABASE_URL: postgres://ngajigaes_app:${NG_APP_DB_PASSWORD}@db:5432/${POSTGRES_DB:-ngajigaes_prod}
```

### `deploy/env.production.example`

Hapus baris `DATABASE_URL=`, ganti dengan:

```
# Tiga sandi berbeda, min. 24 karakter. Compose menyusun DATABASE_URL tiap layanan.
NG_MIGRATE_DB_PASSWORD=GANTI_sandi_peran_migrate
NG_APP_DB_PASSWORD=GANTI_sandi_peran_app
NG_WORKER_DB_PASSWORD=GANTI_sandi_peran_worker
```

`gen-env-staging.sh` di cabang ini sudah mengisi ketiga placeholder itu, juga untuk `production`.

### `app/tests/unit/deploy-compose.test.ts` (bagian produksi)

- Daftar layanan: tambah `roles`.
- "dibatasi CPU dan RAM": kecualikan `roles` seperti `migrate`.
- Tes `gen-env-staging.sh production`: ganti `expect(e.DATABASE_URL).toBe(...)` dan `loadEnv(e)` dengan `loadEnv({ ...e, DATABASE_URL: \`postgres://ngajigaes_app:${e.NG_APP_DB_PASSWORD}@db:5432/ngajigaes_prod\` })`.

### `deploy/README-produksi.md`

- Bagian 2: tambahkan `NG_MIGRATE_DB_PASSWORD NG_APP_DB_PASSWORD NG_WORKER_DB_PASSWORD` ke perulangan pemeriksaan "SAMA".
- Bagian 3: `$DC ps -a` mengharapkan `roles` dan `migrate` Exited (0).
- Bagian 9 butir 12: ganti perintah dengan dua kueri langkah 7 di atas (database `ngajigaes_prod`). `ngajigaes` tetap `t` karena ia superuser bawaan PostgreSQL; yang harus `f` adalah `ngajigaes_app`, `ngajigaes_migrate`, `ngajigaes_worker`, dan `pg_stat_activity` tidak memuat `ngajigaes`.
- Bagian 6 (restore) tidak berubah: `TARGET_URL` tetap superuser.

## Yang belum diuji

- Compose belum dijalankan di kontainer (daemon Docker mati di lingkungan ini, image tidak ditarik). Diperiksa: `docker compose config`, tes unit, dan urutan yang sama ditiru di PostgreSQL 16 lokal dengan sandi nyata per peran.
- Unit systemd belum dijalankan.
- Batas 30 detik belum diukur terhadap data produksi. Uji beban kontainer (`latihan/bukti-beban.sh`) masih mengarahkan web ke superuser.
- PostgreSQL selain 16.
