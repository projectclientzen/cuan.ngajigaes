# Paket pemasangan staging NgajiGaes (Fase 1)

Untuk pemasang VPS. Menyiapkan **staging** (`APP_MODE=test`, data sintetis, semua konektor, kirim WhatsApp dan alarm luar **mati**). Bukan produksi (produksi: [README-produksi.md](README-produksi.md)). Dokumen induk: [OPERASI.md](../eksekusi/OPERASI.md), [RENCANA-AKTIVASI.md](../eksekusi/RENCANA-AKTIVASI.md) Fase 1.

Status: paket ini **sudah dilatih secara lokal** (satu mesin, Docker, TLS self-signed, penyimpanan luar VPS tiruan). Bukti: [eksekusi/bukti-ops/fase1-latihan/](../eksekusi/bukti-ops/fase1-latihan/README.md). Yang **belum** teruji: VPS nyata, domain dan sertifikat nyata (Let's Encrypt/ACME), penyimpanan backup di penyedia nyata, jalur systemd tanpa Docker, kapasitas VPS. Bagian bertanda **[wajib diuji di VPS]** harus diulang di sana.

## Isi folder

| Berkas | Fungsi |
|---|---|
| `Dockerfile` | Image `web` (Next standalone, non-root), `worker` (tsx, non-root), `ops` (pg_dump 16, age, rclone). Multi-stage, `npm ci`. |
| `docker-compose.staging.yml` | db (PostgreSQL 16), migrate, web, tiga worker, proksi (profil `nginx` atau `caddy`), backup terjadwal (profil `ops`), seed (profil `seed`). |
| `nginx/`, `caddy/` | Konfigurasi proksi dari OPERASI bagian 3 sebagai berkas nyata. |
| `systemd/` | Alternatif tanpa Docker. Belum diuji di mesin systemd nyata. |
| `env.staging.example`, `env.ops.example` | Contoh env. Hanya placeholder. |
| `scripts/` | `backup-offsite.sh`, `jadwal-backup.sh`, `restore-offsite.sh`, `retensi-backup.mjs`, `gen-env-staging.sh`, `gen-selfsigned.sh`. |
| `latihan/` | Skrip latihan lokal (bukan untuk VPS): TLS self-signed, penyimpanan luar VPS tiruan, bukti proksi/backup/beban. |

Tidak ada rahasia, domain atau IP asli di folder ini. `.gitignore` di sini menutup `env.staging`, `env.ops`, `*.pem`, `*.key`, `*.age`.

## Yang disediakan pemilik sebelum pemasangan (RENCANA-AKTIVASI B6)

1. VPS Linux x86-64 (usulan awal 4 vCPU, 8 GB RAM, 80 GB SSD; lihat catatan kapasitas di bawah), akses SSH dengan kunci.
2. Domain dan subdomain staging, mis. `staging.<domain>` (bukan domain produksi). Rekaman A/AAAA ke IP VPS.
3. Penyimpanan di luar VPS (bucket S3 kompatibel: Backblaze B2, Cloudflare R2, Wasabi, S3, atau yang lain) dengan **kunci akses khusus backup** (izin tulis, baca, hapus pada satu bucket saja). Bucket dibuat dulu oleh pemilik.
4. Kunci age milik pemilik (bagian "Kunci backup" di bawah).

## Urutan pasang

### 1. Siapkan server

```sh
# sebagai root, sekali saja
apt-get update && apt-get -y upgrade
apt-get install -y ca-certificates curl git ufw chrony openssl
timedatectl set-timezone UTC          # semua jadwal server dalam UTC; tanggal bisnis WIB dihitung aplikasi
# Docker Engine + plugin compose dari repositori resmi Docker (ikuti docs.docker.com/engine/install untuk distribusi Anda)
adduser --disabled-password --gecos "" deploy && usermod -aG docker deploy
```

**Firewall: hanya 22, 80, 443.**

```sh
ufw default deny incoming && ufw default allow outgoing
ufw allow 22/tcp && ufw allow 80/tcp && ufw allow 443/tcp
ufw enable
```

Peringatan: Docker menulis aturan iptables sendiri, sehingga port yang **diterbitkan** (`ports:`) tembus UFW. Karena itu compose ini hanya menerbitkan 80 dan 443 (proksi) dan tidak pernah menerbitkan 5432 atau 3100. Jangan menambah `ports:` ke `db`, `app` atau worker. Periksa setelah naik: `docker ps --format '{{.Names}} {{.Ports}}'` hanya boleh menampilkan `0.0.0.0:80->80` dan `0.0.0.0:443->443`, dan dari komputer lain `nc -vz <ip-vps> 5432` dan `nc -vz <ip-vps> 3100` harus gagal. SSH: nonaktifkan login kata sandi (`PasswordAuthentication no`) dan login root.

### 2. Ambil kode dan buat env

```sh
sudo -iu deploy
git clone <url-repo> ngajigaes && cd ngajigaes && git checkout <cabang-rilis>   # bukan main sebelum keputusan B8
cd deploy
./scripts/gen-env-staging.sh        # membuat env.staging (rahasia acak, 0600) dan env.ops dari contoh
$EDITOR env.staging                 # STAGING_HOST=staging.<domain>
$EDITOR env.ops                     # AGE_RECIPIENT, OFFSITE_REMOTE, RCLONE_CONFIG_OFFSITE_* (lihat bagian backup)
```

Aturan rahasia: `SESSION_SECRET`, `MFA_ENCRYPTION_KEY`, `IDENTITY_KEY` dan kata sandi PostgreSQL staging **berbeda** dari produksi dan tidak pernah disalin antar lingkungan. Simpan salinan `env.staging` terenkripsi di luar VPS (pengelola kata sandi pemilik). Rahasia ini **tidak ikut** backup database.

### 3. Sertifikat TLS

Pilih satu:

- **Caddy (otomatis, paling sederhana)**: `docker compose ... --profile caddy up -d` dengan `Caddyfile` bawaan; Caddy meminta sertifikat Let's Encrypt sendiri begitu DNS sudah menunjuk ke VPS dan port 80/443 terbuka. **[wajib diuji di VPS]** (di latihan hanya varian `Caddyfile.berkas` dengan sertifikat self-signed yang diuji).
- **nginx + certbot**: terbitkan sertifikat di host lalu salin ke folder yang dipasang proksi:
  ```sh
  sudo apt-get install -y certbot
  sudo certbot certonly --standalone -d staging.<domain>        # port 80 harus bebas (proksi belum jalan)
  sudo install -d -m 0755 /srv/ngajigaes-certs
  sudo cp -L /etc/letsencrypt/live/staging.<domain>/{fullchain,privkey}.pem /srv/ngajigaes-certs/
  echo 'NG_CERT_DIR=/srv/ngajigaes-certs' >> env.staging
  # pembaruan: /etc/letsencrypt/renewal-hooks/deploy/ngajigaes.sh menyalin ulang berkas di atas lalu `docker compose ... exec proxy nginx -s reload`
  ```
  **[wajib diuji di VPS]**: sertifikat nyata dan pembaruannya belum pernah dijalankan.

### 4. Bangun dan naikkan

```sh
cd ~/ngajigaes
docker build -f deploy/Dockerfile --target web    -t ngajigaes-web:staging .
docker build -f deploy/Dockerfile --target worker -t ngajigaes-worker:staging .
docker build -f deploy/Dockerfile --target ops    -t ngajigaes-ops:staging .
cd deploy
DC="docker compose --env-file env.staging --env-file env.ops -f docker-compose.staging.yml"
$DC --profile nginx up -d          # atau --profile caddy
$DC ps                              # db healthy, migrate Exited (0), app healthy
```

Urutan otomatis: `db` sehat, `roles` (membuat peran database dan memasang sandi `NG_*_DB_PASSWORD` sebagai superuser), `migrate` (migrasi berurutan sebagai `ngajigaes_migrate`, gagal = web dan worker tidak mulai), lalu web (`ngajigaes_app`) dan worker (`ngajigaes_worker`). Staging yang sudah jalan sebelum pemisahan peran: ikuti [catatan Agen AL](../eksekusi/catatan/agen-AL-peran-db.md).

Data uji sintetis (sekali; sandi diberikan lewat baris perintah, tidak ditulis ke berkas):

```sh
NG_SEED_PASSWORD="$(openssl rand -hex 12)" $DC --profile seed run --rm seed     # catat sandi di pengelola kata sandi
```

Masuk ke `https://staging.<domain>/masuk` dengan akun seed (mis. `owner@ngajigaes.test`) dan sandi tadi. Akun demo atau seed ini **tidak boleh** dipakai di produksi.

### 5. Periksa proksi (wajib sebelum menganggap staging siap)

Skrip `latihan/bukti-proksi.sh` mencontohkan setiap pemeriksaan; di VPS jalankan padanannya dengan domain nyata:

```sh
# a. SSE tanpa buffering: login, ambil cookie, lalu
curl -sSN -H "Cookie: ng_session=..." https://staging.<domain>/api/v1/events
#    harus mencetak `event: hello` seketika dan `event: heartbeat` tiap ~15 dtk, tidak berkelompok. Jangan menempel nilai cookie di tiket atau chat.
# b. HSTS dan cookie
curl -sI https://staging.<domain>/masuk | grep -i strict-transport      # max-age=31536000
#    Set-Cookie sesi (login) harus memuat Secure; HttpOnly; SameSite=lax
# c. X-Forwarded-For ditimpa proksi: 26 login gagal dengan nama berbeda dan XFF palsu berbeda harus berakhir 429 mulai ke-21
# d. dari komputer lain: port 3100 dan 5432 tertutup; hanya 22/80/443 terbuka
```

**Satu sumber per header** (rincian di [KEAMANAN.md](../eksekusi/KEAMANAN.md) 4a):

| Header | Sumber tunggal | Catatan proksi |
|---|---|---|
| CSP, X-Frame-Options, X-Content-Type-Options, Referrer-Policy, Permissions-Policy, COOP, CORP | Aplikasi | Proksi tidak menambah atau menimpa |
| Strict-Transport-Security | Proksi | nginx `proxy_hide_header`, Caddy `header_down -`; jumlahnya harus 1 |

### 6. Backup terenkripsi ke luar VPS

**Kunci backup (dilakukan pemilik, di komputer pemilik, bukan di VPS):**

```sh
age-keygen -o kunci-backup-staging.txt        # mencetak "Public key: age1..."
```

- Salin **hanya** baris `age1...` (kunci publik) ke `AGE_RECIPIENT` di `env.ops`.
- Simpan `kunci-backup-staging.txt` (kunci pribadi) di **dua tempat terpisah di luar VPS** (mis. pengelola kata sandi dan brankas/USB fisik). Kehilangan kunci ini berarti semua backup tidak bisa dibuka. Kunci pribadi tidak pernah dikirim lewat chat atau commit.
- Uji kunci sebelum percaya: `echo uji | age -r age1... | age -d -i kunci-backup-staging.txt` harus mencetak `uji`.

**Penyimpanan luar VPS**: isi `OFFSITE_REMOTE=offsite:<bucket>/cuan-dashboard/staging` dan `RCLONE_CONFIG_OFFSITE_*` di `env.ops` sesuai penyedia ([dokumentasi rclone](https://rclone.org/s3/)). Kunci akses hanya untuk bucket itu.

```sh
$DC --profile nginx --profile ops up -d backup     # penjadwal harian BACKUP_AT_UTC (19:00 UTC = 02:00 WIB)
$DC logs -f backup                                  # putaran, unggah, "verifikasi tujuan OK", retensi
$DC run --rm --no-deps --entrypoint rclone backup ls offsite:<bucket>/cuan-dashboard/staging   # isi tujuan
```

Satu putaran: `pg_dump` → age → `/backup/pending` → unggah → unduh ulang dan cocokkan sha256 → baru dipindah ke `/backup` (folder yang dipantau alarm umur backup) → retensi 14 harian, 8 mingguan, 12 bulanan di tujuan; lokal 3 hari. Putaran gagal tetap di `pending` dan diunggah pada putaran berikutnya; selama gagal, alarm umur backup (`ops:check`) berbunyi setelah 26 jam. Alternatif tanpa Docker: `systemd/ngajigaes-backup.timer`.

### 7. Latihan restore dari luar VPS (sebelum membuka pengiriman apa pun)

Dilakukan pemilik atau orang yang ditunjuk, **dari penyimpanan luar VPS**, ke database baru:

```sh
install -m 0400 -o 1000 -g 1000 /aman/kunci-backup-staging.txt /root/kunci-sementara.txt     # milik uid 1000 agar terbaca kontainer non-root
PGPW=$(grep '^POSTGRES_PASSWORD=' env.staging | cut -d= -f2)
$DC --profile ops run --rm --no-deps -v /root/kunci-sementara.txt:/kunci/pribadi.txt:ro \
  -e AGE_IDENTITY_FILE=/kunci/pribadi.txt -e OFFSITE_REMOTE=offsite:<bucket>/cuan-dashboard/staging \
  -e TARGET_URL="postgres://ngajigaes:$PGPW@db:5432/ngajigaes_restore_uji" \
  --entrypoint /srv/deploy-scripts/restore-offsite.sh backup latest
shred -u /root/kunci-sementara.txt
```

Harus berakhir `VERIFIKASI LULUS` (pembayaran, opt-out, pesan terkirim identik dengan snapshot) dan pengiriman tertutup. Catat waktu (target pulih 4 jam, kehilangan data maksimal 24 jam) di [bukti-ops](../eksekusi/bukti-ops/). Latihan ulang bulanan (OPERASI bagian 7).

### 8. Uji beban di VPS

Ulangi uji beban di staging VPS (100.000 order, 10 pengguna, p95 API ≤ 3 dtk) dengan `latihan/bukti-beban.sh` sebagai contoh. Angka dari mesin latihan bukan angka VPS.

## Rotasi dan pemeliharaan

- **Kunci backup age**: buat pasangan baru, ganti `AGE_RECIPIENT`, mulai ulang `backup`. Backup lama tetap hanya bisa dibuka kunci lama: simpan kunci lama sampai backup terakhir yang dienkripsi dengannya melewati retensi (hingga 12 bulan), atau enkripsi ulang: `rclone cat remote:...dump.age | age -d -i lama.txt | age -r <publik-baru> | rclone rcat remote:...dump.age`, lalu perbarui `.sha256`. Uji restore dengan kunci baru sebelum membuang kunci lama.
- **Kredensial penyimpanan**: buat kunci akses baru, perbarui `env.ops`, `docker compose ... up -d backup`, cabut yang lama setelah satu putaran "verifikasi tujuan OK".
- **Rahasia aplikasi** (`SESSION_SECRET`, `MFA_ENCRYPTION_KEY`, `IDENTITY_KEY`, token konektor): ikuti OPERASI bagian 9 (efek tiap kunci berbeda).
- **Rilis dan rollback**: OPERASI bagian 8. Dengan Docker: `git pull`, build ulang image, `$DC up -d` (migrasi jalan dulu). Rollback kode: tag image sebelumnya (`NG_TAG=...`). Backup tepat sebelum rilis: `$DC run --rm --no-deps --entrypoint /srv/deploy-scripts/backup-offsite.sh backup`.
- **Pembaruan keamanan image**: bangun ulang berkala (`--pull`) dan catat versi dasar yang dipakai.
- **Ukuran image** (latihan lokal): web 407 MB, worker 911 MB, ops 1,55 GB. Disk 80 GB cukup; pangkas image lama dengan `docker image prune`.

## Jalur keluar worker

Bawaan: semua worker hanya di `backend`, jadi staging punya dua lapis pengaman (flag env dan jaringan). Saat fase menyalakan konektor (RENCANA-AKTIVASI Fase 2), **setelah izin pemilik**, tambahkan `-f docker-compose.egress.yml` setelah berkas lain:

```sh
docker compose --env-file env.staging --env-file env.ops \
  -f docker-compose.staging.yml -f docker-compose.vps-override.yml -f docker-compose.egress.yml --profile ops up -d
```

Berkas itu menyambungkan `worker` (sinkron Meta, rekonsiliasi dan katalog Scalev, pekerjaan WooWa) dan `worker-woowa` (kirim WooWa) ke `backend` + `egress`. Sertakan di setiap `up` selama konektor menyala; `up` tanpa berkas itu memutusnya lagi. `worker-crm`, `migrate` dan `db` tetap hanya `backend`. Tidak ada `ports:` untuk worker dan db, jadi tidak ada jalur masuk. Web sudah punya jalan keluar lewat jaringan `edge`.

| Host (HTTPS 443) | Dipakai untuk |
|---|---|
| `graph.facebook.com` | Meta: sinkron belanja dan atribusi (hanya GET) |
| `api.scalev.com` | Scalev: rekonsiliasi order dan katalog |
| `notifapi.com` | WooWa: kirim pesan, laporan, cek sesi |

`backup` memakai `egress` yang sama untuk host penyimpanan di `env.ops`.

**Firewall keluar (opsional, belum diuji di VPS).** UFW `default allow outgoing` tidak membatasi kontainer. Aturan di rantai `DOCKER-USER` bisa membatasi jaringan `egress` ke HTTPS dan DNS saja:

```sh
NET=$(docker network inspect -f '{{(index .IPAM.Config 0).Subnet}}' ngajigaes-staging_egress)
iptables -I DOCKER-USER 1 -s "$NET" -p tcp --dport 443 -j RETURN
iptables -I DOCKER-USER 2 -s "$NET" -p udp --dport 53 -j RETURN
iptables -I DOCKER-USER 3 -s "$NET" -p tcp --dport 53 -j RETURN
iptables -I DOCKER-USER 4 -s "$NET" -j DROP
# batalkan: ulangi keempat baris dengan -D DOCKER-USER (tanpa nomor urut)
```

Batasnya: aturan menyaring port, bukan nama host (IP penyedia berubah-ubah; daftar per host butuh proxy keluar), tidak menutup akses ke layanan di VPS itu sendiri (rantai INPUT), hilang saat reboot, dan subnet bisa berubah bila jaringan dibuat ulang (pasang ulang).

## Catatan kapasitas dan batas

- Jaringan `backend` `internal: true`: secara bawaan worker tidak punya jalur keluar. Dibuka hanya lewat `docker-compose.egress.yml` (lihat "Jalur keluar worker").
- Compose utama tidak memasang batas CPU/RAM. Untuk VPS bersama (yang dipakai situs produksi lain), pakai override `docker-compose.vps-override.yml` yang menetapkan: db 3 CPU / 3 GB, app 1,5 CPU / 1 GB, worker 0,5 CPU / 512 MB, dan menerbitkan app hanya ke loopback `127.0.0.1:3120`.
- PostgreSQL memakai pengaturan default (`shared_buffers=128MB`). Override VPS menaikkannya: `shared_buffers=768MB`, `effective_cache_size=2GB`, `work_mem=8MB`, `maintenance_work_mem=128MB` (untuk db yang dibatasi 3 GB).
- Karena port 80/443 milik nginx host yang melayani situs produksi lain, proksi staging **tidak** boleh naik di kedua port itu. Server block nginx host ada di `nginx/host-staging.conf.example` (meneruskan 443 → `127.0.0.1:3120`; SSE tanpa buffering, XFF ditimpa `$remote_addr`, HSTS satu sumber) — **jangan diaktifkan** sampai pemilik memberi subdomain dan menyetujui `nginx -t` + reload.
- Satu proses web Node melayani semua permintaan (catatan [bukti-perf](../eksekusi/bukti-perf/README.md)).
- Aplikasi mendengarkan `0.0.0.0:3100` **di dalam jaringan kontainer** (agar proksi di kontainer lain bisa menjangkau); pagar pengaman adalah tidak adanya `ports:` dan firewall. Pada pemasangan tanpa Docker aplikasi tetap hanya di `127.0.0.1:3100`.
- Nginx: `add_header` dan `proxy_set_header` tidak diwarisi ke `location` yang mendefinisikan sendiri. Itulah sebabnya header proksi ada di `nginx/proxy-headers.conf` yang di-include di setiap location, dan `add_header` HSTS diulang di location SSE (`proxy_hide_header` di level server tetap diwarisi karena tidak ada location yang menulisnya sendiri) (snippet awal di OPERASI.md kehilangan keduanya pada `/api/v1/events`).
