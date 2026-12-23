# Unit systemd (alternatif tanpa Docker)

Untuk VPS yang dipasang langsung (Node 22, PostgreSQL 16, nginx/Caddy dari paket sistem). **Belum diuji di mesin systemd nyata**: unit ini ditulis dari OPERASI.md bagian 2 dan hanya diperiksa sintaksnya (`systemd-analyze verify` bila tersedia). Jalur Docker (`../docker-compose.staging.yml`) adalah yang dilatih di Fase 1 lokal.

Susunan yang diasumsikan:

| Apa | Lokasi |
|---|---|
| Kode rilis | `/srv/ngajigaes/releases/<tanggal>`, tautan `/srv/ngajigaes/current` (OPERASI bagian 8), `npm ci && npm run build` di folder `app/` |
| Pengguna | `ngajigaes` (tanpa shell login, tanpa hak istimewa), pemilik `/srv/ngajigaes` |
| Env | `/etc/ngajigaes/env` mode 0600 pemilik `root:ngajigaes` (isi mengikuti `../env.staging.example`, tanpa `POSTGRES_*` dan `NG_*_DB_PASSWORD`, ditambah `DATABASE_URL` peran `ngajigaes_app` ke `127.0.0.1`) |
| Env worker | `/etc/ngajigaes/env.worker`, mode sama: satu baris `DATABASE_URL` peran `ngajigaes_worker` |
| Env migrasi | `/etc/ngajigaes/env.migrate`, mode sama: satu baris `MIGRATE_DATABASE_URL` peran `ngajigaes_migrate` |
| Env backup | `/etc/ngajigaes/env.ops` mode 0600 `root:ngajigaes` (hanya dibaca unit backup) |
| Backup | `/var/backups/ngajigaes` (pemilik `ngajigaes`, mode 0700) |

Pasang:

Sebelum migrasi pertama (dan setiap kali sandi peran diganti), buat peran sebagai superuser PostgreSQL. Sandi superuser tidak disimpan di env aplikasi:

```sh
cd /srv/ngajigaes/current/app
read -rs PGSU; read -rs M; read -rs A; read -rs W          # sandi superuser, migrate, app, worker
ADMIN_DATABASE_URL="postgres://postgres:$PGSU@127.0.0.1:5432/<db>" \
  NG_MIGRATE_DB_PASSWORD="$M" NG_APP_DB_PASSWORD="$A" NG_WORKER_DB_PASSWORD="$W" npm run db:roles
unset PGSU M A W
```

```sh
sudo install -m 0644 ngajigaes-*.service ngajigaes-*.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl start ngajigaes-migrate.service          # migrasi dulu
sudo systemctl enable --now ngajigaes-web ngajigaes-worker ngajigaes-worker-crm ngajigaes-worker-woowa
sudo systemctl enable --now ngajigaes-backup.timer       # setelah env.ops terisi dan rclone terpasang
systemctl list-timers 'ngajigaes-*'
```

Web mendengarkan `127.0.0.1:3100` (skrip `npm run start`); proksi nginx/Caddy di host meneruskan ke sana. Ubah `server app:3100` pada `../nginx/staging.conf.template` menjadi `server 127.0.0.1:3100`.
Pada mesin ini `age`, `rclone`, `pg_dump` 16 dan `node` harus ada di PATH unit backup (`apt install age postgresql-client-16 rclone` dari repositori PGDG; versi `age` Debian bookworm 1.1.1 cukup untuk enkripsi/dekripsi).
