# Unit systemd (alternatif tanpa Docker)

Untuk VPS yang dipasang langsung (Node 22, PostgreSQL 16, nginx/Caddy dari paket sistem). **Belum diuji di mesin systemd nyata**: unit ini ditulis dari OPERASI.md bagian 2 dan hanya diperiksa sintaksnya (`systemd-analyze verify` bila tersedia). Jalur Docker (`../docker-compose.staging.yml`) adalah yang dilatih di Fase 1 lokal.

Susunan yang diasumsikan:

| Apa | Lokasi |
|---|---|
| Kode rilis | `/srv/ngajigaes/releases/<tanggal>`, tautan `/srv/ngajigaes/current` (OPERASI bagian 8), `npm ci && npm run build` di folder `app/` |
| Pengguna | `ngajigaes` (tanpa shell login, tanpa hak istimewa), pemilik `/srv/ngajigaes` |
| Env | `/etc/ngajigaes/env` mode 0600 pemilik `root:ngajigaes` (isi mengikuti `../env.staging.example`, tanpa `POSTGRES_*` dan dengan `DATABASE_URL` ke `127.0.0.1`) |
| Env backup | `/etc/ngajigaes/env.ops` mode 0600 `root:ngajigaes` (hanya dibaca unit backup) |
| Backup | `/var/backups/ngajigaes` (pemilik `ngajigaes`, mode 0700) |

Pasang:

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
