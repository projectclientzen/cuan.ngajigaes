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

**7. Verifikasi**: jalankan bagian 9 butir 17, lalu:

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

**BERHENTI dulu**: semua butir bagian 9 kolom "Sebelum" harus lulus.

Urutan: Scalev, lalu Meta. **Kirim WooWa tetap mati** (Fase 4): `WOOWA_SEND_ENABLED=false`, tanpa `WOOWA_API_KEY`. `WOOWA_WEBHOOK_TOKEN` kosong kecuali pemilik mengizinkan [Fase 4a baca saja](#fase-4a-woowa-baca-saja).

Koneksi diatur pemilik di **Pengaturan > Integrasi**, bukan dengan SQL (rincian: [OPERASI.md](../eksekusi/OPERASI.md) bagian 15). Hermes hanya mengisi env dan membuat ulang kontainer. Aplikasi menyimpan nama variabel, bukan nilainya.

Sebelum tiap langkah: backup manual (`$DCO run --rm --no-deps --entrypoint /srv/deploy-scripts/backup-offsite.sh backup`).

```sh
PSQL="$DC exec -T db psql -v ON_ERROR_STOP=1 -U ngajigaes -d ngajigaes_prod"   # hanya untuk membaca bukti
EG="docker compose --env-file env.production --env-file env.ops.production -f docker-compose.production.yml -f docker-compose.egress.yml --profile ops"
```

Selama konektor menyala, **setiap** `up` memakai `$EG`; `$DC up -d` memutus jalan keluar worker.

### 8a. Scalev

1. Hermes mengisi `env.production`: `SCALEV_API_KEY` (tipe Restricted, awalan `rk_`; bila `sk_`, BERHENTI), `SCALEV_WEBHOOK_SIGNING_SECRET` (minimal 16 karakter), `CONNECTORS_ENABLED=true`. `SCALEV_API_BASE_URL` tetap `https://api.scalev.com/v3`; host lain ditolak aplikasi. Lalu `$EG up -d`.
2. Di dashboard Scalev, simpan webhook `https://<subdomain>/api/webhooks/orderscalev`. Event uji harus dibalas 200.
3. Pemilik membuka **Pengaturan > Integrasi > Koneksi Scalev**: isi ID toko Scalev (satu ID), `env:SCALEV_WEBHOOK_SIGNING_SECRET`, `env:SCALEV_API_KEY`, centang aktif, simpan (diminta kode authenticator). Kedua baris "di server" harus **Ada**.
4. **Satu koneksi Scalev aktif saja** di produksi (KEAMANAN R-58). Aplikasi menolak toko kedua dengan kunci yang sama. Toko kedua hanya boleh bila memakai **akun Scalev lain** dengan kuncinya sendiri: aplikasi tidak bisa mengenali dua kunci dari satu akun.
5. Panel **Tarik ulang order Scalev**: biarkan 90 hari terakhir, tekan **Tarik ulang**, lalu "Muat ulang status" sampai "Selesai". Tarik ulang tidak membuat pesan pascapembelian. Sesudahnya rekonsiliasi berjalan sendiri pukul 02.30 WIB; selisih lebih dari 0 memunculkan alarm.
6. **Bukti**: status tarik ulang "Selesai", gagal 0; omzet dan jumlah order 7 hari sama dengan laporan Scalev; satu order tes yang lunas tampil **≤ 10 detik**:

```sh
$PSQL <<'SQL'
select kind, status, row_count, page_count, result from sync_runs order by started_at desc limit 3;
select kind, state, signature_valid, applied_at - occurred_at as jeda from event_inbox order by received_at desc limit 5;
SQL
```

   Semua event asli `signature_valid = f` atau webhook dibalas 401 = skema tanda tangan tidak cocok (belum tervalidasi): BERHENTI dan lapor.
7. **Mundur**: pemilik menghilangkan centang "aktif" (webhook dijawab 503, Scalev mengulang; rekonsiliasi dan pekerjaan antre tidak memanggil Scalev), hapus URL webhook di Scalev, `CONNECTORS_ENABLED=false`, `$DC up -d`. `CONNECTORS_ENABLED=false` **sendiri tidak menghentikan penerimaan webhook**. Data yang sudah masuk tetap ada. Bila data salah: pulihkan dari backup ke database baru (bagian 6), jangan menghapus baris dengan tangan.

### 8b. Meta (setelah Scalev terbukti)

1. Hermes mengisi `META_ACCESS_TOKEN` (`ads_read` saja), `META_GRAPH_VERSION`, `META_AD_ACCOUNT_IDS` (angka tanpa `act_`, dipisah koma), `META_SYNC_ENABLED=true`, lalu `$EG up -d`.
2. Baca identitas akun (token tidak muncul di baris perintah). Mata uang harus `IDR`:

```sh
$EG exec -T worker node -e "const{META_GRAPH_VERSION:v,META_AD_ACCOUNT_IDS:a,META_ACCESS_TOKEN:t}=process.env;fetch('https://graph.facebook.com/'+v+'/act_'+a.split(',')[0]+'?fields=account_id,name,currency,timezone_name',{headers:{Authorization:'Bearer '+t}}).then(r=>r.json()).then(console.log)"
```

3. Pemilik membuka panel **Akun iklan Meta**, isi `act_<angka>`, simpan. Status "Menunggu validasi" sampai sinkron pertama berhasil. Akun di luar `META_AD_ACCOUNT_IDS` ditandai dan tidak disinkronkan.
4. **Bukti**: `sync_runs` `succeeded`; belanja 7 hari sama dengan Ads Manager; rekonsiliasi di aplikasi "cocok". `META_PURCHASE_VALUE_VALIDATED=true` sudah terisi dari contoh (pemilik mencocokkan dengan Ads Manager 23 Des). Cocokkan lagi satu rentang di produksi; bila beda, ubah ke `false` dan lapor.
5. **Mundur**: `META_SYNC_ENABLED=false`, `$EG up -d`. Cabut token di Meta bila dicurigai bocor.

### 8c. Batasi jalan keluar per host (R-59, disarankan; satu langkah, bisa dicabut)

`rilis-produksi.sh` dan `cek-produksi.sh` mengenali pemasangan dari kontainer `proksi-keluar` (ada, hidup atau mati): selama ada, keduanya memakai berkas ini, termasuk saat mundur. Pasang hanya bila checkout produksi sudah memuat skrip versi itu (`grep -c batas-egress deploy/scripts/rilis-produksi.sh` lebih dari 0).

`docker-compose.batas-egress.yml` **menggantikan** `docker-compose.egress.yml`. `worker`, `worker-woowa` dan `backup` hanya di jaringan internal; `app` kehilangan NAT keluar. Keempatnya hanya bisa keluar lewat `proksi-keluar`:

| Layanan | Port proksi | Host yang diteruskan |
|---|---|---|
| `app`, `worker`, `backup` | 3128 | `api.scalev.com`, `graph.facebook.com`, host `RCLONE_CONFIG_OFFSITE_ENDPOINT`, `EGRESS_HOSTS_TAMBAHAN` |
| `worker-woowa` | 3129 | `notifapi.com` saja |

Pemisahan per port ini mengatur konfigurasi, bukan isolasi antar kontainer: kontainer di jaringan internal secara teknis bisa memanggil port lain.

Fase 4 (kirim WooWa): pengiriman otomatis jalan dari `worker-woowa` tanpa tambahan apa pun. Tombol **Uji internal** dijalankan `app`, jadi butuh `EGRESS_HOSTS_TAMBAHAN=notifapi.com` di `env.ops.production`, lalu `up -d`. Tanpa baris itu uji gagal dan alur tidak bisa dinyalakan.

Butuh `docker compose version` 2.24 ke atas dan `docker run --rm ngajigaes-worker:produksi node -v` 22.21 ke atas. Kurang dari itu: jangan pasang.

```sh
EG="docker compose --env-file env.production --env-file env.ops.production -f docker-compose.production.yml -f docker-compose.batas-egress.yml --profile ops"
$EG down && $EG up -d      # down sekali karena jaringan edge dibuat ulang. JANGAN pakai -v (menghapus data). Aplikasi mati kira-kira 1 menit.
```

Sesudah terpasang, `$EG` di atas yang dipakai untuk **setiap** `up` manual; `rilis-produksi.sh` memilihnya sendiri. `up` tanpa berkas ini membuka kembali jalan keluar (`cek-produksi.sh` menandainya `lewat proksi GAGAL`).

Periksa (butir 11 bagian 9 tidak berlaku lagi; pakai ini):

```sh
P='fetch(process.argv[1],{signal:AbortSignal.timeout(8000)}).then(r=>console.log(r.status),()=>console.log("GAGAL"))'
for s in app worker backup; do echo "$s: $($EG exec -T $s node -e "$P" https://api.scalev.com/v3) $($EG exec -T $s node -e "$P" https://example.com) $($EG exec -T -e NODE_USE_ENV_PROXY=0 $s node -e "$P" https://1.1.1.1)"; done
# Lulus: tiap baris "<kode HTTP> GAGAL GAGAL".
echo "worker-woowa: $($EG exec -T worker-woowa node -e "$P" https://api.scalev.com/v3) $($EG exec -T -e NODE_USE_ENV_PROXY=0 worker-woowa node -e "$P" https://1.1.1.1)"   # Lulus: "GAGAL GAGAL". Jangan uji notifapi.com sebelum Fase 4.
curl -s -o /dev/null -w '%{http_code}\n' https://$PROD_HOST/masuk   # 200: nginx host masih menjangkau app
$EG logs --tail 20 proksi-keluar                                    # "tolak <host>:443" = ada yang mencoba keluar ke host lain
```

Cabut: `$EG down` (ikut menghapus kontainer `proksi-keluar`, sehingga skrip kembali ke perilaku lama), lalu `up -d` dengan susunan sebelumnya (`$DC` atau `docker-compose.egress.yml`). Rilis ke hash yang tidak memuat berkas ini ditolak selama masih terpasang.

Yang **tidak** dibatasi: akses kontainer ke layanan di VPS itu sendiri dan situs lain di VPS. Periksa terpisah.

## Fase 4a WooWa baca saja

Keputusan pemilik 25 Des: webhook masuk WooWa menyala, **pengiriman tetap mati**. Nomor yang dipakai adalah nomor utama FU, jadi tidak boleh ada satu pun pesan keluar. `WOOWA_SEND_ENABLED` tetap `false`, `WOOWA_API_KEY` tetap kosong. Jangan jalankan langkah OPERASI.md bagian 12.

**Batas yang perlu pemilik tahu.** Balasan hanya menjadi tugas "Balas pelanggan" bila nomornya sudah tersimpan dari order Scalev; selain itu tercatat `unknown_number`. STOP tetap memblokir nomornya, dikenal atau tidak. Sesudah rilis, isi nomor order lama: [OPERASI.md](../eksekusi/OPERASI.md) bagian 16 (dry-run dulu).

Butuh rilis yang memuat bagian ini (`deploy/scripts/rilis-produksi.sh <hash>`; `grep -c 'woowa: mode' deploy/scripts/cek-produksi.sh` lebih dari 0). Jalankan sebagai root, `PROD_HOST` terisi:

```sh
cd /srv/ngajigaes-produksi/deploy
F=docker-compose.egress.yml
[ -n "$(docker ps -aq --filter label=com.docker.compose.project=ngajigaes-produksi --filter label=com.docker.compose.service=proksi-keluar)" ] && F=docker-compose.batas-egress.yml
UP="docker compose --env-file env.production --env-file env.ops.production -f docker-compose.production.yml -f $F --profile ops"
PSQL="$UP exec -T db psql -v ON_ERROR_STOP=1 -U ngajigaes -d ngajigaes_prod"
```

### 1. Isi env

Kode toko milik nomor WooWa itu. Bila lebih dari satu baris, tanya pemilik:

```sh
$PSQL -Atc "select code, name from stores where status = 'active' order by code"
TOKO=isi-kode-dari-baris-di-atas
```

```sh
install -d -m 0700 /root/ngajigaes-aktivasi
cp -p env.production /root/ngajigaes-aktivasi/env.production.sebelum-4a
isi() { if grep -q "^$1=" env.production; then sed -i "s|^$1=.*|$1=$2|" env.production; else printf '%s=%s\n' "$1" "$2" >> env.production; fi; }
[ -z "$(tail -c1 env.production)" ] || echo >> env.production
isi WOOWA_WEBHOOK_TOKEN "$(openssl rand -hex 32)"      # 32 byte acak, aman di URL; tidak dicetak
isi WOOWA_WEBHOOK_STORE "$TOKO"
stat -c '%a' env.production                             # 600
$UP up -d --no-deps app                                 # hanya web yang membaca token dan kode toko
```

### 2. Periksa

nginx dulu (R-36): zona laju dan log WooWa. Harus `2` atau lebih; kalau kurang, jalankan "Butir 9, pasang ulang" (bagian 9).

```sh
nginx -T 2>/dev/null | grep -c 'zone=woowa_webhooks_produksi'
```

Token salah 404, token benar 200, baris bertambah satu:

```sh
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://$PROD_HOST/api/webhooks/woowa/x      # 404
T=$(grep '^WOOWA_WEBHOOK_TOKEN=' env.production | cut -d= -f2-)
$PSQL -Atc "select count(*) from woowa_inbound"
printf 'url = "https://%s/api/webhooks/woowa/%s"\n' "$PROD_HOST" "$T" |
  curl -s -w ' %{http_code}\n' -K - -H 'Content-Type: application/json' -d "{\"uji\":\"hermes-$(date +%s)\"}"   # {"status":"diterima"} 200
$PSQL -Atc "select count(*) from woowa_inbound"                                                # +1
printf '%s\n' "${T:?}" | grep -rlF -f - /var/log/nginx/ | wc -l                                # 0 = token tidak tercatat
```

Tidak bisa mengirim:

```sh
./scripts/cek-produksi.sh                                   # "woowa: mode=baca saja LULUS"
$UP exec -T worker-woowa sh -c 'echo "$WOOWA_SEND_ENABLED,${WOOWA_API_KEY:+ADA}"'            # false,
$UP logs worker-woowa | grep 'transport' | tail -1          # "transport recording"
$PSQL -Atc "select count(*) from woowa_live_switch where enabled"                              # 0
$PSQL -Atc "select count(*) from messages where mode <> 'simulation' and status not in ('queued','blocked','cancelled','failed')"   # 0
grep -c notifapi env.ops.production                         # 0: app dan worker tidak boleh ke notifapi.com. Di batas-egress (8c) worker-woowa punya jalur sendiri, tetapi tanpa kunci dan flag ia hanya perekam
```

Satu baris beda dari komentarnya: matikan (bagian 4) dan lapor.

### 3. Serahkan URL ke pemilik

URL memuat token, jadi URL = rahasia. Kirim **langsung ke pemilik** lewat jalur pribadi. Jangan ke repo, laporan, log, atau chat Claude.

```sh
echo "https://$PROD_HOST/api/webhooks/woowa/$T"; unset T
```

Pemilik menempelnya di dashboard WooWa, menu My WhatsApp, Set Webhook (lokasi menu dari catatan PRD 11, belum diverifikasi dengan akun). Bila sudah ada URL webhook lain di sana, catat dulu: WooWa bisa menimpanya. Yang dibaca aplikasi hanya pesan pribadi masuk; grup dan pesan keluar sendiri diabaikan.

Sesudah pemilik memasang, minta satu pesan biasa dari nomor lain, lalu lihat bentuknya (kunci dan jenis nilai, tanpa nomor atau isi; hanya nilai pilihan pendek `type`, `direction`, `message_type`, `group_flag` yang tampil):

```sh
$UP exec -T worker npm run --silent woowa:bentuk -- --hari 7
```

Keluaran ini boleh masuk laporan. Tidak ada baris baru = webhook belum sampai, atau WooWa mengirim selain JSON (aplikasi menjawab 400 dan tidak menyimpan): lapor. Uji STOP hanya dari nomor cadangan: nomor itu terblokir permanen, jadi jangan pakai nomor uji internal.

### 4. Mematikan

Di shell yang sama (`UP` dan `isi` dari atas):

```sh
isi WOOWA_WEBHOOK_TOKEN ""
isi WOOWA_WEBHOOK_TOKEN_PREVIOUS ""
$UP up -d --no-deps app
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://$PROD_HOST/api/webhooks/woowa/x     # 404
./scripts/cek-produksi.sh                                   # "woowa: mode=mati LULUS"
```

Minta pemilik menghapus URL di dashboard WooWa. Selama mati, STOP yang masuk tidak tercatat.

## 9. Gerbang keamanan live (daftar periksa final, KESIAPAN butir 11)

Pemeriksaan rutin: `deploy/scripts/cek-produksi.sh` (health, butir 12 dan 17, umur backup). Tabel di bawah tetap dipakai penuh sebelum menyalakan konektor; skrip tidak menggantikannya.

Jalankan dari `/srv/ngajigaes-produksi/deploy` dengan `DC`, `DCO`, `EG`, `PSQL` (bagian 2 dan 8) dan `PROD_HOST` terisi. Tulis hasil tiap baris di laporan. **Satu baris "Sebelum" gagal = konektor tidak dinyalakan. Satu baris "Sesudah" gagal = mundur (bagian 8) dan lapor.**

### Sebelum menyalakan

| # | Periksa | Perintah | Lulus bila |
|---|---|---|---|
| 1 | Mode dan flag | `$DC exec -T app printenv APP_MODE CONNECTORS_ENABLED META_SYNC_ENABLED WOOWA_SEND_ENABLED ALERTS_ENABLED` | `live`, lalu `false` empat kali (atau `true` hanya untuk konektor yang sudah diizinkan) |
| 2 | WooWa tidak mengirim | `$DC exec -T app sh -c 'echo "$WOOWA_SEND_ENABLED,${WOOWA_API_KEY:+ADA},${WOOWA_WEBHOOK_TOKEN:+ADA}"'`; `curl -s -o /dev/null -w '%{http_code}\n' -X POST https://$PROD_HOST/api/webhooks/woowa/x`; baris `woowa:` di `cek-produksi.sh` | mati: `false,,`; `404`; `mode=mati LULUS`. Atau baca saja (Fase 4a, seizin pemilik): `false,,ADA`; `404`; `mode=baca saja LULUS` |
| 3 | Rahasia beda dari staging, berkas 0600 | perulangan `SAMA` bagian 2; `stat -c '%a %n' env.production env.ops.production` | tidak ada `SAMA`; `600` |
| 4 | Header | `curl -sI https://$PROD_HOST/masuk` | CSP dengan `nonce-`, `X-Frame-Options: DENY`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`; `Strict-Transport-Security` tepat satu |
| 5 | Cookie | bagian 7 | `__Host-ng_session`, `Secure`, `HttpOnly`, `SameSite=lax` |
| 6 | Port (dari komputer di luar VPS) | `for p in 5432 3100 3120 3130; do nc -vz -w5 <ip> $p; done` | semua gagal |
| 7 | Tanpa sesi ditolak | `for u in integrations orders overview events; do curl -s -o /dev/null -w '%{http_code} ' --max-time 10 https://$PROD_HOST/api/v1/$u; done; echo`; `curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'Content-Type: application/json' -H "Origin: https://$PROD_HOST" -d '{}' https://$PROD_HOST/api/v1/demo/crm` | `401 401 401 401`; `404` |
| 8 | CSRF | `curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'Content-Type: application/json' -H 'Origin: https://lain.example' -d '{}' https://$PROD_HOST/api/v1/session` | `403` |
| 9 | Batas laju masuk di nginx | `for i in $(seq 30); do curl -s -o /dev/null -w '%{http_code} ' -X POST -H 'Content-Type: application/json' -H "Origin: https://$PROD_HOST" -d '{}' https://$PROD_HOST/api/v1/session; done; echo` (isi kosong: tidak mengunci akun) | awalnya `422`, lalu muncul `429`. Semua `422` = server block lama: jalankan "Butir 9, pasang ulang" |
| 10 | Webhook menolak yang tidak sah | `W=https://$PROD_HOST/api/webhooks/orderscalev; curl -s -o /dev/null -w '%{http_code} ' -H 'Content-Type: text/plain' -d x $W; head -c 600000 /dev/zero \| curl -s -o /dev/null -w '%{http_code} ' -H 'Content-Type: application/json' --data-binary @- $W; curl -s -w ' %{http_code}\n' -H 'Content-Type: application/json' -H 'x-scalev-hmac-sha256: salah' -d '{}' $W` | `415 413`, lalu `503` (belum ada koneksi) |
| 11 | Jalan keluar worker tertutup | `for s in worker worker-crm worker-woowa; do echo -n "$s "; $DC exec -T $s node -e "fetch('https://api.scalev.com',{signal:AbortSignal.timeout(8000)}).then(r=>console.log(r.status),()=>console.log('GAGAL'))"; done` | tiga `GAGAL` |
| 12 | Backup tidak memegang rahasia konektor dan aplikasi | `$DCO run --rm --no-deps --entrypoint sh backup -c 'printenv SCALEV_API_KEY SCALEV_WEBHOOK_SIGNING_SECRET META_ACCESS_TOKEN WOOWA_API_KEY WOOWA_WEBHOOK_TOKEN SESSION_SECRET MFA_ENCRYPTION_KEY IDENTITY_KEY \| grep -c .'` | `0` |
| 13 | Rahasia tidak di image | `for i in web worker ops; do docker run --rm --entrypoint sh ngajigaes-$i:produksi -c 'find / -xdev \( -name "env.production*" -o -name "env.staging*" -o -name "env.ops*" -o -name ".env*" \) 2>/dev/null; env'; done` | tidak ada berkas env tercetak; `env` tanpa nilai rahasia |
| 14 | Backup terenkripsi, restore lulus (R2 menyusul, bagian 10) | bagian 5 dan 6 | `age-encryption.org/v1`; `VERIFIKASI LULUS` |
| 15 | Tanpa akun uji | query bagian 4 | `1\|0` |
| 16 | Dependensi | di checkout rilis: `cd app && npm audit --omit=dev` | tanpa temuan tinggi atau kritis |
| 17 | **R-01: web dan worker bukan superuser** | perintah "Butir 17" di bawah | `ngajigaes_app\|f` dan `ngajigaes_worker\|f`; koneksi hanya dari dua peran itu, keduanya muncul, tanpa `ngajigaes` |
| 18 | Akun pemilik ber-MFA | `$PSQL -Atc "select count(*) from users u where 'owner' = any(u.roles) and not exists (select 1 from user_mfa m where m.user_id = u.id and m.confirmed_at is not null)"` | `0` |

Butir 9, pasang ulang (bila server block di host masih lama). Cek 5 situs sebelum dan sesudah:

```sh
cp /etc/nginx/sites-available/ngajigaes-produksi /root/arsip-hapus/ngajigaes-produksi.$(date +%Y%m%d%H%M)
PROD_HOST=$PROD_HOST envsubst '${PROD_HOST}' < nginx/host-production.conf.example > /etc/nginx/sites-available/ngajigaes-produksi
nginx -t && systemctl reload nginx                    # nginx -t gagal = salin kembali arsip, jangan reload
cek5
```

Butir 17. `POSTGRES_USER` (`ngajigaes`) memang tetap superuser; yang diperiksa adalah peran yang dipakai aplikasi. `curl` membuat web membuka koneksi (ditutup lagi setelah sekitar 10 detik menganggur), jadi jalankan berurutan:

```sh
curl -s http://127.0.0.1:3130/api/v1/health; echo
$DC exec -T db psql -U ngajigaes -d ngajigaes_prod -At \
  -c "select rolname, rolsuper from pg_roles where rolname in ('ngajigaes_app','ngajigaes_worker') order by 1" \
  -c "select usename, count(*) from pg_stat_activity where datname = 'ngajigaes_prod' and backend_type = 'client backend' and pid <> pg_backend_pid() group by 1 order by 1"
```

### Sesudah menyalakan tiap konektor

| # | Periksa | Perintah | Lulus bila |
|---|---|---|---|
| 19 | Jalan keluar hanya worker yang perlu | perulangan butir 11 dengan `$EG exec` | `worker` dan `worker-woowa` membalas angka status; `worker-crm` `GAGAL` |
| 20 | Tanda tangan salah ditolak | baris `curl` terakhir butir 10 | `401` `SIGNATURE_INVALID` |
| 21 | Satu koneksi Scalev aktif (dua hanya bila akun Scalev berbeda, R-58), tanpa order ganda antar toko | `$PSQL -Atc "select count(*) from connections where provider='scalev' and mode='live' and enabled" -c "select count(*) from (select external_id from orders group by 1 having count(distinct store_id) > 1) x"` | `1` lalu `0` |
| 22 | Kirim ulang event tidak menggandakan | kirim ulang satu event dari dashboard Scalev | balasan `duplikat`; jumlah order dan omzet tetap |
| 23 | Rahasia tidak di log, log proksi atau database | perulangan di bawah | tidak ada `BOCOR` |

```sh
for k in NG_MIGRATE_DB_PASSWORD NG_APP_DB_PASSWORD NG_WORKER_DB_PASSWORD SESSION_SECRET MFA_ENCRYPTION_KEY IDENTITY_KEY POSTGRES_PASSWORD SCALEV_API_KEY SCALEV_WEBHOOK_SIGNING_SECRET META_ACCESS_TOKEN; do
  v=$(grep "^$k=" env.production | cut -d= -f2-); [ -n "$v" ] || continue
  $EG logs --no-color 2>&1 | grep -qF -- "$v" && echo "BOCOR log $k"
  cat /var/log/nginx/*.log 2>/dev/null | grep -qF -- "$v" && echo "BOCOR nginx $k"
  $DC exec -T db pg_dump -U ngajigaes ngajigaes_prod | grep -qF -- "$v" && echo "BOCOR db $k"
done; echo selesai
```

### Disarankan, bukan gerbang

- **Jalan keluar kontainer** tidak dibatasi per host (KEAMANAN R-59). Host yang benar-benar dipakai: `api.scalev.com:443`, `graph.facebook.com:443` (web dan worker) dan endpoint R2 `<id-akun>.r2.cloudflarestorage.com:443` (backup). Periksa dari `app` bahwa layanan situs lain di host tidak terjangkau; bila terjangkau, tutup dengan UFW atau rantai `DOCKER-USER` ([README.md](README.md) "Jalur keluar worker").
- **Uji penetrasi eksternal** belum pernah dilakukan.

### Bila sesi atau sandi pemilik dicurigai dicuri

1. `$DC exec -T worker npm run aktivasi:atur-sandi -- --login <email> --sementara` (tambah `--reset-mfa` bila authenticator juga dicurigai). Ini mencabut semua sesi.
2. Pemilik masuk, mengganti sandi, dan memeriksa Pengaturan > Integrasi (nama referensi, koneksi aktif).
3. Ganti `SCALEV_API_KEY`, `SCALEV_WEBHOOK_SIGNING_SECRET` dan `META_ACCESS_TOKEN` di penyedia bila server ikut dicurigai, lalu `$EG up -d`.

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

**Jalur utama** (dari `/srv/ngajigaes-produksi`), lalu kirim blok `RINGKASAN` apa adanya sebagai bukti:

```sh
deploy/scripts/rilis-produksi.sh <hash rilis yang disetujui>
deploy/scripts/cek-produksi.sh
```

Sekali saja sebelum rilis pertama, buat daftar 5 situs tetangga di VPS (satu host per baris, tanpa `https://`; jangan masuk repo): `/etc/ngajigaes/cek5.list`, `chmod 600`.

Checkout yang belum memuat skripnya (rilis pertama yang membawa skrip): jalankan langsung dari hash barunya, agar titik mundur tetap hash lama:

```sh
cd /srv/ngajigaes-produksi && git fetch && git show <hash>:deploy/scripts/rilis-produksi.sh | NG_REPO=$PWD bash -s -- <hash>
```

Urutan `rilis-produksi.sh`: tolak bila pohon git kotor, hash tidak ada atau daftar situs hilang; backup manual; tag image `:sebelum`; cek5; checkout; bangun tiga image; `up -d` (bila batas-egress bagian 8c terpasang: `docker-compose.batas-egress.yml`; bila tidak, `docker-compose.egress.yml` ikut otomatis saat salah satu `CONNECTORS_ENABLED`, `META_SYNC_ENABLED`, `WOOWA_SEND_ENABLED` bernilai `true`); tunggu health; status migrasi; cek5. Bila build, `up` atau health gagal: kode, tag `:produksi` dan kontainer dikembalikan ke versi sebelumnya dan baris `MUNDUR` tercetak. Keluar 0 hanya bila berhasil dan cek5 sama. `MUNDUR GAGAL` atau situs `BERUBAH` = BERHENTI dan lapor.

`cek-produksi.sh` hanya membaca: hash, flag env, status kontainer, health, status batas-egress, butir 12 dan 17 bagian 9, umur backup, jumlah order dan insight 7 hari, sinkron Meta terakhir. Keluar 1 bila ada `GAGAL`.

**Cadangan manual** (bila skrip tidak bisa dipakai):

```sh
$DCO run --rm --no-deps --entrypoint /srv/deploy-scripts/backup-offsite.sh backup
for i in web worker ops; do docker tag ngajigaes-$i:produksi ngajigaes-$i:sebelum; done
git fetch && git checkout <hash baru>    # lalu bangun tiga image seperti bagian 3, dan `$DC up -d` (atau `$EG up -d`)
```

Mundur: `NG_TAG=sebelum $DC up -d`. Bila rilis baru membawa migrasi, `migrate` versi lama menolak database itu: pakai `NG_TAG=sebelum $DC up -d --no-deps app worker worker-crm worker-woowa`. Migrasi tidak bisa dibatalkan; bila versi lama tidak jalan dengan skema baru, pulihkan backup ke database baru (OPERASI bagian 6).
