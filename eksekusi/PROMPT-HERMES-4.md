# Prompt Hermes 4 · Hapus aman DB berisi nama pelanggan + dua sisa tugas

Tanggal: 22 Des 2026. Disetujui pemilik: hapus `ngajigaes_meta_live` **dengan syarat** tidak ada layanan lain yang memakainya.
Kerjakan berurutan. T1 wajib selesai dulu. Bahasa laporan: Indonesia.

## Aturan umum

- Jangan menulis domain produksi, IP publik, ID akun iklan, token, nama pelanggan atau isi file env ke repo, commit, atau laporan. Tulis jalur file saja, bukan isinya.
- Jangan menyentuh database, container, atau konfigurasi milik 5 situs produksi (dashboard-ngajigaes, labbaika-reporting, munaja-app, zen-workspace, zenprojectspace). Hanya membaca untuk pengecekan.
- Jangan memakai `DROP DATABASE ... WITH (FORCE)`.
- Jika ragu di langkah mana pun: **berhenti, jangan hapus, laporkan**.
- Agen Q dan Agen R bekerja paralel di branch `agen/performa-ringkasan` dan `agen/impor-keputusan`. Jangan ubah berkas di `app/` kecuali catatan laporanmu; kalau perlu perbaikan kode, laporkan saja.
- Hanya `ngajigaes_meta_live` yang dihapus. `ngajigaes_meta_v2`, `ngajigaes_meta_v3`, `ngajigaes_test`, `ngajigaes_dev` tetap.

## T1 · Hapus aman `ngajigaes_meta_live` (cluster `127.0.0.1:54329`)

**1. Cek koneksi aktif**

```sql
SELECT pid, usename, application_name, client_addr, backend_start, state
FROM pg_stat_activity WHERE datname = 'ngajigaes_meta_live';
```

- Kosong: lanjut.
- Ada koneksi dari proses Hermes sendiri (skrip validasi, psql): hentikan proses itu, cek ulang.
- Ada koneksi lain yang tidak dikenali: **BERHENTI**, laporkan `application_name` dan `usename`.

**2. Cek apakah situs lain memakai database atau port ini.** Cetak jalur file yang cocok saja, jangan isinya.

```bash
# file konfigurasi di folder umum aplikasi
grep -rIl --exclude-dir=node_modules --exclude-dir=.git --exclude-dir=.next \
  -e 'ngajigaes_meta_live' -e ':54329' \
  /var/www /opt /srv /home /root /etc 2>/dev/null

# env container Docker (nama container saja)
for c in $(docker ps -aq); do
  docker inspect "$c" --format '{{.Name}} {{json .Config.Env}}' \
    | grep -qE 'ngajigaes_meta_live|:54329' && docker inspect "$c" --format '{{.Name}}'
done

# unit systemd, pm2, crontab
grep -rIl -e 'ngajigaes_meta_live' -e ':54329' /etc/systemd /root/.pm2 2>/dev/null
crontab -l 2>/dev/null | grep -nE 'ngajigaes_meta_live|54329'
```

- Hasil hanya file milik Hermes atau repo NgajiGaes (`app/.pgdata/*`, `/root/.hermes/*`, skrip validasi): lanjut. Jika file itu mengarah ke `ngajigaes_meta_live`, ubah ke `ngajigaes_meta_v3` atau hapus barisnya.
- Hasil menyentuh salah satu dari 5 situs produksi atau container yang bukan `ngajigaes-staging`: **BERHENTI, jangan hapus**, laporkan jalurnya.

**3. Cadangan sebelum hapus** (di luar repo, izin ketat)

```bash
install -d -m 700 /root/arsip-hapus
F=/root/arsip-hapus/ngajigaes_meta_live-$(date +%Y%m%d).dump
pg_dump -h 127.0.0.1 -p 54329 -U <user> -Fc ngajigaes_meta_live > "$F"
chmod 600 "$F"
pg_restore -l "$F" | head -5   # pastikan cadangan terbaca
```

- Jika pemilik sudah memberi kunci publik age: `age -r <kunci_publik> -o "$F.age" "$F" && shred -u "$F"`.
- Jika belum: biarkan file `.dump` dengan izin 600 di `/root/arsip-hapus/` (folder 700).
- Catat ukuran file dan jumlah tabel di laporan.

**4. Hapus**

```sql
DROP DATABASE ngajigaes_meta_live;
```

**5. Cek setelah hapus**

- `\l` tidak lagi menampilkan `ngajigaes_meta_live`; empat DB lain masih ada.
- 5 situs produksi masih menjawab (kode HTTP 200/301/302). Catat **nama situs + kode HTTP** saja, tanpa domain.
- `docker ps` untuk `ngajigaes-staging` tetap sehat.
- Gerbang NgajiGaes tetap jalan: `npm run test:integration` dari `app/` memakai `ngajigaes_test`.

**6. Jadwal hapus cadangan (7 hari)**

```bash
echo 'shred -u /root/arsip-hapus/ngajigaes_meta_live-*' | at now + 7 days
```

- Jika `at` tidak tersedia, jangan pasang cron baru. Tulis tanggal hapus di laporan; pemilik/orchestrator yang mengingatkan.

## T2 · Ulang H02 untuk tanggal 19 Des 2026 (data sudah stabil)

Sebelumnya 19 Des selisih Rp4 + 1 impresi karena data hari terakhir belum stabil.

1. Ekspor ulang Ads Manager (UI) akun iklan kedua, rentang 13–19 Des 2026, kolom sama seperti sebelumnya. Simpan di luar repo, izin 600.
2. Sinkron ulang API untuk rentang yang sama ke `ngajigaes_meta_v3` (skrip `scripts/validate-meta-live.ts`, GET saja).
3. Bandingkan per hari: spend, impresi, klik tautan. Masukkan lewat rekonsiliasi `/iklan` (empat mata + MFA) seperti sebelumnya.
4. Target: 7/7 hari identik. Jika 19 Des masih selisih, catat nilainya dan dugaan penyebab (pembulatan tampilan UI vs presisi API).

## T3 · Uji beban ulang di jam sepi (PROMPT-HERMES-3 T4.3)

1. Jalankan hanya antara **00.00–05.00 WIB**.
   Tepat sebelum uji: `git pull origin main-g5fjx8`, bangun ulang image staging, dan catat hash commit yang diuji di laporan. Agen Q sedang mempercepat query ringkasan; versi terbarunya yang perlu diukur. Jangan menarik branch `agen/*`.
2. Pakai `deploy/docker-compose.vps-override.yml` (batas CPU/RAM + tuning PostgreSQL) bersama `docker-compose.staging.yml`.
3. Skenario sama: 100k order; ringkasan 1 pengguna, ringkasan 10 pengguna, campuran 10 pengguna.
4. Catat p50/p95/p99 dan pemakaian CPU/RAM host selama uji; cek 5 situs produksi tetap menjawab selama dan setelah uji.
5. Jika p95 masih > 3 dtk: jalankan `EXPLAIN (ANALYZE, BUFFERS)` untuk 3 query terlama (ambil dari log `log_min_duration_statement`) dan lampirkan rencananya (tanpa data pribadi).

## Laporan

Branch `hermes/kebersihan-data-2` dari `origin/main-g5fjx8`. Satu file `eksekusi/catatan/hermes-4.md` berisi:

| Tugas | Status | Bukti |
|---|---|---|
| T1 langkah 1–6 | Selesai / Berhenti di langkah X | hasil tiap langkah (tanpa domain, token, nama) |
| T2 | Lulus 7/7 / Selisih | tabel per hari |
| T3 | Lulus / Gagal | p50/p95/p99, CPU/RAM, query lambat |

Hasil uji beban diperbarui juga di `eksekusi/bukti-ops/fase1-vps/LAPORAN-STAGING.md` (baris 8). Push branch, jangan merge ke `main-g5fjx8`.
Sebelum push: `git grep` bersih dari deret digit ≥12 yang bukan sintetis, `EAA`, `Bearer`, domain produksi.
