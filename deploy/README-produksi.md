# Produksi NgajiGaes: urutan untuk Hermes

Dasar: [KEPUTUSAN-B1-B5.md](../eksekusi/KEPUTUSAN-B1-B5.md) "subdomain staging menjadi produksi" (23 Des 2026). Pemilik tidak memakai terminal; semua perintah dijalankan Hermes di VPS. Latar umum (kapasitas, proksi, rotasi): [README.md](README.md).

Status paket: compose produksi, gen env, impor satu pemilik, sandi sementara, backup dan restore sudah dijalankan di Docker lokal (lokal saja dan S3 tiruan). **Belum diuji**: VPS nyata, nginx host, sertifikat, R2 nyata, konektor nyata. Pemisahan peran database (layanan `roles`, R-01) **belum dijalankan di kontainer**: diuji di PostgreSQL 16 lokal dan `docker compose config`.

Produksi yang sudah berjalan dengan kode sebelum peran dipisah: jangan ulangi bagian 2 sampai 7, ikuti "Pasang peran DB pada produksi yang SUDAH berjalan".

## Aturan

- Tidak ada nama host, IP, email, token atau ID akun di repo, laporan atau branch. Nilai asli hanya di berkas di VPS.
- Jangan `docker compose down -v`, jangan `docker system prune`, jangan sentuh server block atau stack situs lain.
- Cek 5 situs produksi **sebelum dan sesudah** setiap `up` besar dan setiap `nginx reload`:

```sh
SITUS="situs1 situs2 situs3 situs4 situs5"     # isi di shell VPS, jangan ditulis ke repo
cek5() { for u in $SITUS; do curl -s -o /dev/null -w '%{http_code} ' --max-time 15 "https://$u"; done; echo; }
cek5
```

**BERHENTI** dan lapor bila: salah satu situs berubah; `nginx -t` gagal; migrasi gagal; `app` tidak healthy; restore tidak berakhir `VERIFIKASI LULUS`; perintah apa pun meminta mengirim pesan, mengubah iklan atau menulis ke Scalev.

## 0. Yang harus diminta ke pemilik lebih dulu

| Yang dibutuhkan | Untuk |
|---|---|
| Alamat email untuk login | bagian 4 |
| Toko: nama, kode, ID toko Scalev | bagian 4 (B1.1) |
| Target omzet, pagu iklan, dana tes per bulan | bagian 4 (B1.2, B1.4, B1.5) |
| Produk aktif: SKU, nama, harga, ID varian Scalev | bagian 4 (B3.1). ID varian bisa dibaca dari dashboard Scalev |

Tanpa B1.2, B1.4, B1.5 dan B3.1 akun pemilik tidak bisa dibuat. Jangan mengarang angka.

## 1. Ambil kode (checkout terpisah dari staging)

```sh
git clone <url-repo> /srv/ngajigaes-produksi && cd /srv/ngajigaes-produksi
git checkout <hash rilis yang disetujui>     # catat hash
cd deploy
cek5
```

## 2. Env produksi

```sh
./scripts/gen-env-staging.sh production      # env.production (rahasia acak, 0600) dan env.ops.production
DC="docker compose --env-file env.production -f docker-compose.production.yml"
DCO="docker compose --env-file env.production --env-file env.ops.production -f docker-compose.production.yml --profile ops"
# rahasia harus berbeda dari staging; tidak boleh ada keluaran "SAMA"
for k in POSTGRES_PASSWORD NG_MIGRATE_DB_PASSWORD NG_APP_DB_PASSWORD NG_WORKER_DB_PASSWORD SESSION_SECRET MFA_ENCRYPTION_KEY IDENTITY_KEY; do
  [ "$(grep "^$k=" env.production)" = "$(grep "^$k=" /srv/ngajigaes-staging/deploy/env.staging)" ] && echo "SAMA $k"; done
```

Minta pemilik menyimpan `SESSION_SECRET`, `MFA_ENCRYPTION_KEY` dan `IDENTITY_KEY` di pengelola kata sandi: rahasia ini tidak ikut backup database. Tanpa `IDENTITY_KEY` dan `MFA_ENCRYPTION_KEY` yang sama, hasil restore tidak utuh. Kirim sekali, seperti kunci backup di bagian 5.

## 3. Naikkan stack (konektor mati)

Staging boleh tetap hidup: produksi memakai `127.0.0.1:3130`, staging `3120`.

```sh
cd /srv/ngajigaes-produksi
nice -n 10 docker build -f deploy/Dockerfile --target web    -t ngajigaes-web:produksi .
nice -n 10 docker build -f deploy/Dockerfile --target worker -t ngajigaes-worker:produksi .
nice -n 10 docker build -f deploy/Dockerfile --target ops    -t ngajigaes-ops:produksi .
cd deploy
$DC up -d                                            # urutan: db, roles (db:roles), migrate, lalu web dan worker
$DC ps -a                                            # db healthy, roles dan migrate Exited (0), app healthy
$DC logs roles | tail -1                             # "Peran siap ... Sandi dipasang: ngajigaes_migrate, ngajigaes_app, ngajigaes_worker."
curl -s http://127.0.0.1:3130/api/v1/health          # "status":"ok"
docker ps --format '{{.Names}} {{.Ports}}' | grep ngajigaes-produksi   # hanya app: 127.0.0.1:3130->3100
$DC exec -T worker node -e "fetch('https://api.scalev.com').then(r=>console.log(r.status),e=>console.log('GAGAL',e.cause?.code))"   # harus GAGAL
cek5
```

Peran database: `POSTGRES_USER` (superuser) hanya dipakai `db`, `roles` dan pemulihan. Web dan backup masuk sebagai `ngajigaes_app`, worker sebagai `ngajigaes_worker`, migrasi sebagai `ngajigaes_migrate` ([KEAMANAN.md](../eksekusi/KEAMANAN.md) bagian 3k). Ganti sandi peran: ubah `NG_*_DB_PASSWORD` di `env.production`, lalu `$DC up -d`.

Bila `app` atau worker berhenti dengan pesan "Mode live butuh ..." atau "... terlalu lemah", periksa `env.production`. Itu disengaja.

Env tidak sah (rahasia kosong, pendek, atau masih contoh): `app` keluar lalu restart berulang. `$DC logs app | tail` menyebut nama variabelnya.

## 4. Akun pemilik (satu-satunya pengguna)

Berkas keputusan berisi email asli, jadi disimpan di luar repo.

```sh
install -d -m 0700 /root/ngajigaes-aktivasi
F=/root/ngajigaes-aktivasi/keputusan.yaml
install -m 0600 ../eksekusi/keputusan/keputusan.satu-owner.contoh.yaml "$F"
# Isi $F: ganti SEMUA nilai (contoh), ganti pemilik@ganti.example dengan email asli (huruf kecil), set contoh: false.
chown 1000:1000 "$F"                                  # kontainer berjalan sebagai uid 1000
AK="$DC run --rm --no-deps -v $F:/tmp/keputusan.yaml:ro worker npm run"
$AK aktivasi:cek   -- --berkas /tmp/keputusan.yaml      # harus "Lengkap dan sah."
$AK aktivasi:impor -- --berkas /tmp/keputusan.yaml      # dry-run: minta pemilik menyetujui daftar perubahan
$AK aktivasi:impor -- --berkas /tmp/keputusan.yaml --terapkan
```

`id_scalev` wajib di produksi: ID toko Scalev asli (angka atau `store_xxx`, ditulis dalam tanda kutip), sama dengan yang dipakai saat T4 ulang Hermes 5. Nilai karangan seperti ID seed membuat katalog Scalev menolak (400); `aktivasi:cek` menolak format yang salah, tetapi tidak bisa tahu ID itu milik toko yang benar.

Impor menolak `contoh: true`, login berdomain `.test`/`.example` dan toko tanpa `id_scalev` di live. Periksa tidak ada akun uji (harus `1|0`):

```sh
$DC exec -T db psql -U ngajigaes -d ngajigaes_prod -Atc "select count(*), count(*) filter (where login ~* '(\.|@)(test|example|invalid|localhost)\$') from users"
```

Sandi **jangan** diterbitkan dulu: lakukan di bagian 7, setelah alamat produksi aktif (berlaku 24 jam).

## 5. Backup harian terenkripsi di VPS (wajib sebelum data asli)

Keputusan pemilik 23 Des 2026: produksi menyala dulu, R2 menyusul (bagian 10). Sampai itu `OFFSITE_REMOTE=` dibiarkan kosong (bawaan contoh): backup terenkripsi hanya di volume VPS (`/backup`).

**Risiko yang diterima pemilik**: VPS hilang = backup ikut hilang. Data isian manual (target, biaya, rekonsiliasi, catatan CRM, pengaturan) tidak bisa dipulihkan; order Scalev dan belanja Meta bisa ditarik ulang. Sebut di laporan.

Kunci age dibuat di RAM (`/dev/shm`), tidak pernah menyentuh disk. Selesaikan bagian 5 dan 6 dalam satu sesi: reboot menghapus kunci, dan backup yang dienkripsi dengan kunci yang hilang tidak bisa dibuka.

```sh
K=/dev/shm/ng-kunci; install -d -m 0700 $K
docker run --rm --entrypoint age-keygen ngajigaes-ops:produksi > $K/pribadi.txt     # mencetak "Public key: age1..."
chmod 0400 $K/pribadi.txt && chown -R 1000:1000 $K
# Uji kunci SEBELUM dipakai: harus mencetak "uji"
echo uji | docker run --rm -i -v $K/pribadi.txt:/k:ro --entrypoint sh ngajigaes-ops:produksi -c 'age -r "$(grep -o "age1[0-9a-z]*" /k | head -1)" | age -d -i /k'
sed -i "s#^AGE_RECIPIENT=.*#AGE_RECIPIENT=$(grep -o 'age1[0-9a-z]*' $K/pribadi.txt | head -1)#" env.ops.production
$DCO run --rm --no-deps --entrypoint /srv/deploy-scripts/backup-offsite.sh backup   # "selesai"; PERINGATAN OFFSITE_REMOTE kosong itu wajar
$DCO up -d backup                                    # harian 19:00 UTC = 02:00 WIB
$DCO run --rm --no-deps --entrypoint sh backup -c 'ls /backup'    # ada .dump.age, .sha256, .snapshot.json
$DCO run --rm --no-deps --entrypoint sh backup -c 'head -c 21 "$(ls /backup/*.dump.age | tail -1)"; echo'   # age-encryption.org/v1
$DC exec -T worker npm run ops:check                 # baris backup: ok
```

**Alarm umur backup**: worker memeriksa volume backup; lebih tua dari 26 jam (`OPS_BACKUP_MAX_AGE_HOURS`) memunculkan pita merah di aplikasi. Tidak ada kanal alarm luar (keputusan pemilik), jadi pemilik melihatnya saat membuka aplikasi. Alarm ini **tidak** membedakan salinan lokal dari R2: hijau bukan berarti ada salinan luar VPS. Bila backup gagal (env salah, tujuan tidak terjangkau), berkas tertahan di `pending` dan alarm berbunyi.

## 6. Latihan restore dari salinan (wajib lulus), lalu serahkan dan hapus kunci

```sh
PGPW=$(grep '^POSTGRES_PASSWORD=' env.production | cut -d= -f2)
$DCO run --rm --no-deps -v $K/pribadi.txt:/kunci/pribadi.txt:ro -e AGE_IDENTITY_FILE=/kunci/pribadi.txt \
  -e TARGET_URL="postgres://ngajigaes:$PGPW@db:5432/ngajigaes_restore_uji" \
  --entrypoint /srv/deploy-scripts/restore-offsite.sh backup latest        # harus "VERIFIKASI LULUS"
$DC exec -T db dropdb -U ngajigaes ngajigaes_restore_uji                    # hapus DB uji
```

Catat waktu pulih (tanpa data) di laporan. Lalu:

1. Kirim baris `AGE-SECRET-KEY-1...` dari `$K/pribadi.txt` ke pemilik **sekali** lewat chat. Minta disimpan di **dua tempat** di luar VPS (pengelola kata sandi dan satu lagi), lalu pesan chat dihapus.
2. Minta pemilik membalas **6 karakter terakhir** dari yang disimpan. Cocokkan dengan `grep AGE-SECRET $K/pribadi.txt | tail -c 7`.
3. Hanya setelah cocok: `shred -u $K/pribadi.txt && rmdir $K`.

Jangan menulis kunci pribadi ke laporan, berkas di disk, atau log. Latihan restore bulanan butuh kunci dari pemilik lagi: taruh di `$K`, jalankan bagian 6, `shred -u`.

## 7. Pindahkan subdomain dari staging ke produksi

Syarat: bagian 3 sampai 6 lulus. Sertifikat yang sudah ada untuk subdomain itu dipakai lagi.

```sh
cd /srv/ngajigaes-produksi/deploy
TS=$(date +%Y%m%d%H%M); tar czf /root/arsip-hapus/nginx-sebelum-produksi-$TS.tgz /etc/nginx
cek5
ls -l /etc/nginx/sites-enabled/ | grep ngajigaes      # harus: ngajigaes-staging
export PROD_HOST=<subdomain pemilik>                  # di shell VPS saja
envsubst '${PROD_HOST}' < nginx/host-production.conf.example > /etc/nginx/sites-available/ngajigaes-produksi
rm /etc/nginx/sites-enabled/ngajigaes-staging         # hanya symlink
ln -s /etc/nginx/sites-available/ngajigaes-produksi /etc/nginx/sites-enabled/
nginx -t && systemctl reload nginx                    # nginx -t gagal = jalankan "Mundur", JANGAN reload paksa
cek5
curl -s https://$PROD_HOST/api/v1/health              # "status":"ok"
curl -sI https://$PROD_HOST/masuk                     # 200, HSTS satu kali
curl -sN --max-time 20 -o /dev/null -w '%{http_code}\n' https://$PROD_HOST/api/v1/events   # 401 cepat
```

**Mundur** (staging harus masih jalan):

```sh
rm /etc/nginx/sites-enabled/ngajigaes-produksi
ln -s /etc/nginx/sites-available/ngajigaes-staging /etc/nginx/sites-enabled/
nginx -t && systemctl reload nginx && cek5
```

Lalu periksa cookie sesi dengan sandi sementara pertama (dipakai Hermes, tidak dikirim ke pemilik):

```sh
L=<email pemilik>
$DC exec -T worker npm run aktivasi:atur-sandi -- --login "$L" --sementara          # salin sandinya
read -rs PW
curl -s -D - -o /dev/null -H "Origin: https://$PROD_HOST" -H 'Content-Type: application/json' \
  --data "{\"login\":\"$L\",\"password\":\"$PW\"}" https://$PROD_HOST/api/v1/session | grep -i set-cookie
# harus: __Host-ng_session=...; Secure; HttpOnly; SameSite=lax. Jangan salin nilai cookie ke laporan.
unset PW
# Terbitkan ulang: sesi uji tercabut, sandi lama mati. Sandi INI yang dikirim ke pemilik.
$DC exec -T worker npm run aktivasi:atur-sandi -- --login "$L" --sementara
```

Kirim sandi sementara kedua ke pemilik **sekali**, bersama login dan alamat `/masuk`. Pemilik mengganti sandi, mendaftarkan authenticator, dan menyimpan kode pemulihan MFA di luar HP. PWA di HP memakai alamat yang sama; bila masih menampilkan data lama, tutup dan buka lagi.

Setelah pemilik berhasil masuk, matikan staging (volume tetap ada):

```sh
cd /srv/ngajigaes-staging/deploy
docker compose --env-file env.staging --env-file env.ops -f docker-compose.staging.yml -f docker-compose.vps-override.yml --profile ops stop
cek5
```

Staging dinyalakan lagi hanya saat uji (`start`). Bila perlu alamat: subdomain lain dengan DNS dari pemilik, sertifikat baru, dan `nginx/host-staging.conf.example`.

## Pasang peran DB pada produksi yang SUDAH berjalan

Untuk produksi yang dinaikkan dengan kode tanpa migrasi 1160 (web dan worker masih superuser). Bila produksi belum pernah naik, lewati: bagian 3 sudah memasang peran. Web mati dari langkah 4 sampai 6 (nginx membalas 502), jadi pilih jam sepi dan beri tahu pemilik. Bila konektor sudah menyala, ganti setiap `$DC up` di bawah dengan `$EG up` (bagian 8).

```sh
cd /srv/ngajigaes-produksi/deploy
DC="docker compose --env-file env.production -f docker-compose.production.yml"
DCO="docker compose --env-file env.production --env-file env.ops.production -f docker-compose.production.yml --profile ops"
cek5
```

**1. Backup dan titik mundur** (kode lama, belum ada yang berubah):

```sh
$DCO run --rm --no-deps --entrypoint /srv/deploy-scripts/backup-offsite.sh backup     # harus "selesai"
for i in web worker ops; do docker tag ngajigaes-$i:produksi ngajigaes-$i:sebelum; done
git rev-parse --short HEAD                                                            # catat: hash lama
install -d -m 0700 /root/ngajigaes-aktivasi
install -m 0600 env.production /root/ngajigaes-aktivasi/env.production.sebelum-peran
```

**2. Env**: tambahkan tiga sandi peran (tidak tercetak). Kode lama mengabaikannya. Biarkan baris `DATABASE_URL` sampai langkah 7.

```sh
echo >> env.production
for p in MIGRATE APP WORKER; do
  grep -q "^NG_${p}_DB_PASSWORD=" env.production || echo "NG_${p}_DB_PASSWORD=$(openssl rand -hex 32)" >> env.production
done
grep -c "^NG_.*_DB_PASSWORD=" env.production          # harus 3
```

**3. Kode baru dan image** (web masih melayani):

```sh
cd /srv/ngajigaes-produksi && git fetch && git checkout <hash rilis yang disetujui>
for t in web worker ops; do nice -n 10 docker build -f deploy/Dockerfile --target $t -t ngajigaes-$t:produksi . || break; done
cd deploy
```

**4. Hentikan proses yang memegang koneksi**, agar pemindahan kepemilikan tidak menunggu lock:

```sh
$DCO stop app worker worker-crm worker-woowa backup
```

**5. `db:roles`** (superuser; satu transaksi, gagal = tidak ada yang berubah):

```sh
$DC run --rm roles                                    # "Peran siap ... Sandi dipasang: ngajigaes_migrate, ngajigaes_app, ngajigaes_worker."
```

**6. Migrasi lalu naikkan**:

```sh
$DC run --rm migrate                                  # memuat "diterapkan 1160_peran_aplikasi.sql"
$DC up -d
$DCO up -d backup
$DC ps -a                                             # roles dan migrate Exited (0), app healthy
```

**7. Verifikasi**: jalankan bagian 9 butir 12, lalu:

```sh
curl -s http://127.0.0.1:3130/api/v1/health           # "status":"ok"
$DC exec -T worker npm run ops:check                  # migrasi tertunda 0
$DC logs --since 10m app worker worker-crm worker-woowa 2>&1 | grep -ciE "permission denied|statement timeout"   # 0
$DCO run --rm --no-deps --entrypoint /srv/deploy-scripts/backup-offsite.sh backup     # backup sebagai ngajigaes_app: "selesai"
cek5
```

Minta pemilik masuk dan membuka Ringkasan. Semua lulus: hapus URL superuser lama dengan `sed -i '/^DATABASE_URL=/d' env.production` (compose sudah menimpanya).

**Mundur.** Migrasi 1160 tidak menghapus atau mengubah data. `--no-deps` wajib: `migrate` versi lama menolak database yang sudah memuat 1160.

- Aplikasi baru bermasalah, peran sehat (tetap bukan superuser):

  ```sh
  NG_TAG=sebelum $DC up -d --no-deps app worker worker-crm worker-woowa
  NG_TAG=sebelum $DCO up -d --no-deps backup
  ```

- Peran bermasalah (kembali ke superuser; **konektor harus mati** selama itu, KEAMANAN bagian 6):

  ```sh
  cd /srv/ngajigaes-produksi && git checkout <hash lama> && cd deploy
  install -m 0600 /root/ngajigaes-aktivasi/env.production.sebelum-peran env.production
  NG_TAG=sebelum $DC up -d --no-deps app worker worker-crm worker-woowa
  NG_TAG=sebelum $DCO up -d --no-deps backup
  ```

  Peran, grant dan kepemilikan baru boleh ditinggal. Lapor keluaran galatnya.

## 8. Menyalakan konektor (dokumen saja; jangan dijalankan tanpa izin tertulis pemilik per langkah)

**BERHENTI dulu**: gerbang bagian 9 harus terisi, termasuk butir 12 (R-01).

Urutan: Scalev, lalu Meta. **WooWa tetap mati** (Fase 4): `WOOWA_SEND_ENABLED=false`, tanpa `WOOWA_API_KEY`.

Sebelum tiap langkah: backup manual (`$DCO run --rm --no-deps --entrypoint /srv/deploy-scripts/backup-offsite.sh backup`).

```sh
PSQL="$DC exec -T db psql -v ON_ERROR_STOP=1 -U ngajigaes -d ngajigaes_prod"   # SQL diberikan lewat: $PSQL <<'SQL' ... SQL
EG="docker compose --env-file env.production --env-file env.ops.production -f docker-compose.production.yml -f docker-compose.egress.yml --profile ops"
```

Selama konektor menyala, **setiap** `up` memakai `$EG`; `$DC up -d` memutus jalan keluar worker.

### 8a. Scalev

1. Isi `SCALEV_API_KEY` (tipe Restricted, awalan `rk_`; bila `sk_`, BERHENTI) dan `SCALEV_WEBHOOK_SIGNING_SECRET` (minimal 16 karakter) di `env.production`.
2. Buat koneksi (database hanya menyimpan referensi rahasia). Ganti `<KODE_TOKO>`:

```sql
insert into connections (store_id, provider, secret_ref, webhook_secret_ref, mode, status)
select id, 'scalev', 'env:SCALEV_API_KEY', 'env:SCALEV_WEBHOOK_SIGNING_SECRET', 'live', 'pending_validation'
  from stores where code = '<KODE_TOKO>';
```

   Harus `INSERT 0 1`. Hanya boleh ada satu koneksi Scalev live (lebih dari satu = webhook ditolak 409).
3. `CONNECTORS_ENABLED=true`, lalu `$EG up -d`. Katalog dan audit pixel Scalev ikut terjadwal harian.
4. Di dashboard Scalev, isi URL webhook `https://<subdomain>/api/webhooks/orderscalev`. Event uji harus dibalas 200.
5. Backfill 90 hari (sekali):

```sql
insert into jobs (store_id, queue, kind, payload, dedupe_key)
select store_id, 'reconcile', 'orders.sync',
       jsonb_build_object('connectionId', id, 'kind', 'backfill',
         'from', to_char(now() at time zone 'utc' - interval '90 days', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')),
       'backfill:' || id || ':90d'
  from connections where provider = 'scalev' and mode = 'live';
```

```sql
select kind, status, row_count, page_count, started_at, finished_at, errors from sync_runs order by started_at desc limit 3;
```

6. **Bukti**: `sync_runs` `succeeded`; omzet dan jumlah order 7 hari di aplikasi sama dengan laporan Scalev; satu order baru yang lunas tampil **≤ 10 detik**:

```sql
select kind, state, signature_valid, applied_at - occurred_at as jeda from event_inbox order by received_at desc limit 5;
```

7. **Mundur**: hapus URL webhook di Scalev, `CONNECTORS_ENABLED=false`, `$DC up -d` (tanpa berkas egress). Data yang sudah masuk tetap ada. Bila data salah: pulihkan dari backup ke database baru (bagian 6), jangan menghapus baris dengan tangan.

Belum ada: rekonsiliasi order harian otomatis. Aplikasi hanya menjalankan backfill di atas dan menerima webhook. Order yang webhooknya hilang baru terambil bila backfill diulang (ganti akhiran `dedupe_key`).

### 8b. Meta (setelah Scalev terbukti)

1. Isi `META_ACCESS_TOKEN` (`ads_read` saja), `META_GRAPH_VERSION`, `META_AD_ACCOUNT_IDS` (angka tanpa `act_`) di `env.production`, lalu `$EG up -d`.
2. Baca identitas akun (token tidak muncul di baris perintah):

```sh
$EG exec -T worker node -e "const{META_GRAPH_VERSION:v,META_AD_ACCOUNT_IDS:a,META_ACCESS_TOKEN:t}=process.env;fetch('https://graph.facebook.com/'+v+'/act_'+a.split(',')[0]+'?fields=account_id,name,currency,timezone_name',{headers:{Authorization:'Bearer '+t}}).then(r=>r.json()).then(console.log)"
```

3. Daftarkan koneksi, akun dan toko:

```sql
insert into connections (store_id, provider, external_account, secret_ref, mode, status)
select id, 'meta', '<ID_AKUN>', 'env:META_ACCESS_TOKEN', 'live', 'pending_validation' from stores where code = '<KODE_TOKO>';
insert into ad_accounts (connection_id, account_ext, name, timezone_name, currency)
select id, '<ID_AKUN>', '<NAMA_AKUN>', '<ZONA_WAKTU>', '<MATA_UANG>' from connections where provider = 'meta' and external_account = '<ID_AKUN>';
insert into ad_store_links (account_id, store_id, starts_on)
select a.id, s.id, '<TANGGAL_MULAI>' from ad_accounts a, stores s where a.account_ext = '<ID_AKUN>' and s.code = '<KODE_TOKO>';
```

4. `META_SYNC_ENABLED=true`, `$EG up -d`. Worker menjalankan backfill 30 hari lalu sinkron tiap 30 menit.
5. **Bukti**: `sync_runs` `succeeded`; belanja 7 hari sama dengan Ads Manager; rekonsiliasi di aplikasi "cocok". `META_PURCHASE_VALUE_VALIDATED=true` sudah terisi dari contoh (pemilik mencocokkan dengan Ads Manager 23 Des). Cocokkan lagi satu rentang di produksi; bila beda, ubah ke `false` dan lapor.
6. **Mundur**: `META_SYNC_ENABLED=false`, `$EG up -d`. Cabut token di Meta bila dicurigai bocor.

## 9. Gerbang keamanan live (tinjauan akhir KESIAPAN butir 11)

Isi hasil tiap baris di laporan. Satu baris gagal = konektor tidak dinyalakan.

| # | Periksa | Perintah | Lulus bila |
|---|---|---|---|
| 1 | Mode dan flag | `$DC exec -T app printenv APP_MODE CONNECTORS_ENABLED META_SYNC_ENABLED WOOWA_SEND_ENABLED ALERTS_ENABLED META_PURCHASE_VALUE_VALIDATED` | baris pertama `live`; `true` hanya `META_PURCHASE_VALUE_VALIDATED` dan flag konektor yang sudah diizinkan |
| 2 | Rahasia berbeda dari staging (termasuk tiga sandi peran), berkas 0600 | perulangan `SAMA` bagian 2; `stat -c '%a %n' env.production env.ops.production` | tidak ada `SAMA`; `600` |
| 3 | Header | `curl -sI https://$PROD_HOST/masuk` | CSP dengan `nonce-`, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`; HSTS tepat satu |
| 4 | Cookie | bagian 7 | `__Host-`, `Secure`, `HttpOnly`, `SameSite=lax` |
| 5 | Port | dari komputer di luar VPS: `nc -vz <ip> 5432 3100 3120 3130` | semua gagal |
| 6 | Egress | perintah `fetch` bagian 3 di `worker`, `worker-crm`, `worker-woowa` | tanpa konektor: semua `GAGAL`. Dengan `$EG`: hanya `worker-crm` `GAGAL` |
| 7 | Rahasia tidak di image | `for i in web worker ops; do docker run --rm --entrypoint sh ngajigaes-$i:produksi -c 'find / -xdev \( -name "env.production*" -o -name "env.staging*" -o -name "env.ops*" -o -name ".env*" \) 2>/dev/null; env'; done` | tidak ada berkas env tercetak; `env` tanpa nilai rahasia |
| 8 | Rahasia tidak di log | perulangan di bawah tabel | tidak ada `BOCOR` |
| 9 | Backup terenkripsi (lokal; R2 menyusul bagian 10), restore lulus | bagian 5 dan 6 | `age-encryption.org/v1`; `VERIFIKASI LULUS` |
| 10 | Tanpa akun uji dan data uji | query bagian 4 | `1\|0` |
| 11 | Dependensi | di checkout rilis: `cd app && npm audit --omit=dev` | tanpa temuan tinggi atau kritis |
| 12 | **R-01: web dan worker bukan superuser PostgreSQL** | perintah "Butir 12" di bawah tabel | `ngajigaes_app\|f` dan `ngajigaes_worker\|f`; daftar koneksi hanya `ngajigaes_app` dan `ngajigaes_worker`, keduanya muncul, tanpa `ngajigaes` |

Butir 12. `POSTGRES_USER` (`ngajigaes`) memang tetap superuser; yang diperiksa adalah peran yang dipakai aplikasi. `curl` membuat web membuka koneksi (ditutup lagi setelah sekitar 10 detik menganggur), jadi jalankan kedua baris berurutan:

```sh
curl -s http://127.0.0.1:3130/api/v1/health; echo
$DC exec -T db psql -U ngajigaes -d ngajigaes_prod -At \
  -c "select rolname, rolsuper from pg_roles where rolname in ('ngajigaes_app','ngajigaes_worker') order by 1" \
  -c "select usename, count(*) from pg_stat_activity where datname = 'ngajigaes_prod' and backend_type = 'client backend' and pid <> pg_backend_pid() group by 1 order by 1"
```

Perulangan butir 8:

```sh
for k in NG_MIGRATE_DB_PASSWORD NG_APP_DB_PASSWORD NG_WORKER_DB_PASSWORD SESSION_SECRET MFA_ENCRYPTION_KEY IDENTITY_KEY POSTGRES_PASSWORD SCALEV_API_KEY SCALEV_WEBHOOK_SIGNING_SECRET META_ACCESS_TOKEN; do
  v=$(grep "^$k=" env.production | cut -d= -f2-); [ -n "$v" ] && $DCO logs --no-color 2>&1 | grep -qF -- "$v" && echo "BOCOR $k"; done
```

Belum pernah dilakukan: uji penetrasi eksternal.

## 10. Pasang R2 (saat kredensial tersedia; wajib sebelum WhatsApp)

Kredensial R2 sudah ada di VPS, jadi boleh dipasang bersama produksi (tetap bukan gerbang). Bagian 5 dan 6 (lokal) tetap wajib lulus. Keputusan pemilik 23 Des: **bucket dan token bersama** dengan aplikasi lain, awalan `cuan-dashboard/produksi`. Jangan membaca, menimpa atau menghapus awalan lain, dan jangan memakai `rclone sync`, `delete` atau `purge` pada bucket. Risiko yang diterima: token berlaku per bucket, jadi container backup yang dibobol bisa membaca atau menghapus backup aplikasi lain. Skrip backup dan restore menolak `OFFSITE_REMOTE` berupa remote yang bukan `remote:bucket/cuan-dashboard/<nama>` (path lokal `/...` boleh). Jangan salin nilai kredensial ke laporan.

1. Di `env.ops.production`: hapus baris `OFFSITE_REMOTE=`, buka komentar blok R2, isi `<bucket>`, `<id-akun>` dan kunci akses dari env server yang sudah ada. `OFFSITE_REMOTE` berakhir `/cuan-dashboard/produksi`. `AGE_RECIPIENT` tidak berubah.
2. Jalankan berurutan. Riwayat lokal **harus naik dulu**: setelah R2 aktif, skrip hanya menyimpan 3 hari di VPS.

```sh
$DCO stop backup
$DCO run --rm --no-deps --entrypoint sh backup -c 'rclone copy /backup "$OFFSITE_REMOTE" --max-depth 1 --include "*.dump.age" --include "*.sha256" --include "*.snapshot.json" --s3-no-check-bucket'
$DCO run --rm --no-deps --entrypoint /srv/deploy-scripts/backup-offsite.sh backup   # "verifikasi tujuan OK", tanpa PERINGATAN
$DCO run --rm --no-deps --entrypoint sh backup -c 'rclone lsf "$OFFSITE_REMOTE"'    # ada .dump.age, .sha256, .snapshot.json
$DCO run --rm --no-deps --entrypoint sh backup -c 'rclone cat "$OFFSITE_REMOTE/$(rclone lsf "$OFFSITE_REMOTE" --files-only --include "*.dump.age" | tail -1)" | head -c 21; echo'   # age-encryption.org/v1
$DCO up -d backup                                    # penjadwal memuat env baru
```

3. Latihan restore dari R2: minta kunci pribadi ke pemilik, taruh di `$K`, jalankan bagian 6 (sekarang mengambil dari R2), harus `VERIFIKASI LULUS`, `shred -u`.

## Rilis dan mundur versi aplikasi

```sh
$DCO run --rm --no-deps --entrypoint /srv/deploy-scripts/backup-offsite.sh backup
for i in web worker ops; do docker tag ngajigaes-$i:produksi ngajigaes-$i:sebelum; done
git fetch && git checkout <hash baru>    # lalu bangun tiga image seperti bagian 3, dan `$DC up -d` (atau `$EG up -d`)
```

Mundur: `NG_TAG=sebelum $DC up -d`. Bila rilis baru membawa migrasi, `migrate` versi lama menolak database itu: pakai `NG_TAG=sebelum $DC up -d --no-deps app worker worker-crm worker-woowa`. Migrasi tidak bisa dibatalkan; bila versi lama tidak jalan dengan skema baru, pulihkan backup ke database baru (OPERASI bagian 6).
