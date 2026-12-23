# Agen AF: jalur keluar worker, healthcheck, label panel Alarm

Cabang `agen/deploy-egress`. Tanpa migrasi. Belum diterapkan atau diuji di VPS; `docker compose config` lulus, kontainer tidak dijalankan.

## Perubahan

- Berkas baru `deploy/docker-compose.egress.yml` (opt-in) menambah jaringan `egress` ke `worker` dan `worker-woowa`. Compose utama tidak berubah perilakunya: worker hanya di `backend`. Tidak ada `ports:` baru.
- Healthcheck image web: `/masuk` → `/api/v1/health` (200 untuk ok dan degraded, 503 bila DB tak terbaca).
- Panel Pengaturan > Alarm tidak lagi berlabel "menunggu keputusan pemilik (B5)". Angka jeda ulang dan batas backup tetap nilai bawaan.

Penerapan sekarang TIDAK memakai `docker-compose.egress.yml`; jangan ubah flag. Berkas itu baru ditambahkan ke `DC` pada RENCANA-AKTIVASI Fase 2, setelah izin pemilik (`-f docker-compose.vps-override.yml -f docker-compose.egress.yml`).

## Langkah Hermes di VPS

Hanya stack `ngajigaes-staging`. Jangan `docker compose down -v`, jangan `docker system prune`, jangan sentuh nginx host atau stack lain.

```sh
cd ~/ngajigaes/deploy
DC="docker compose --env-file env.staging --env-file env.ops -f docker-compose.staging.yml -f docker-compose.vps-override.yml --profile ops"
```

1. Catat status 5 situs produksi (`curl -s -o /dev/null -w '%{http_code}\n' https://<situs>`) dan `docker ps`.
2. Cadangkan: `$DC run --rm --no-deps --entrypoint /srv/deploy-scripts/backup-offsite.sh backup`. Bila penyimpanan luar belum diisi: `$DC exec -T db pg_dump -U ngajigaes -Fc ngajigaes_staging > ~/staging-sebelum-AF.dump` (`chmod 600`). Lanjut hanya bila berkas tidak kosong.
3. Simpan image lama: `docker tag ngajigaes-web:staging ngajigaes-web:sebelum-af` (sama untuk `ngajigaes-worker`). Catat commit sekarang (`git rev-parse HEAD`).
4. Ambil kode (cabang rilis yang sudah memuat perubahan ini), pastikan semua flag konektor, kirim dan alarm di `env.staging` masih mati.
5. Bangun dari akar repo: `docker build -f deploy/Dockerfile --target web -t ngajigaes-web:staging .` lalu `--target worker -t ngajigaes-worker:staging .`
6. `$DC up -d` (compose membuat ulang kontainer yang berubah; `db` tidak perlu dihentikan).
7. Periksa:
   - `$DC ps`: `app` healthy.
   - `curl -s http://127.0.0.1:3120/api/v1/health` = `ok` (`degraded` = ada migrasi tertunda, periksa `migrate`).
   - Worker belum boleh punya jalan keluar: `$DC exec worker node -e "fetch('https://api.scalev.com').then(r=>console.log(r.status),e=>console.log('GAGAL',e.cause?.code))"` harus `GAGAL`; sama untuk `worker-woowa`. Perintah ini tanpa token. Saat Fase 2 dengan berkas egress, keduanya mencetak angka status dan `worker-crm` tetap `GAGAL`.
   - `docker ps --format '{{.Names}} {{.Ports}}'`: db dan worker tanpa port terbit; app hanya `127.0.0.1:3120`.
8. Cek ulang 5 situs produksi, bandingkan dengan langkah 1.
9. Firewall keluar (`deploy/README.md` "Jalur keluar worker") opsional, relevan saat Fase 2; pasang hanya bila pemilik menyetujui perubahan iptables di VPS bersama.

Rollback: kembalikan tag `sebelum-af` ke `:staging`, `git checkout <commit lama>`, `$DC up -d`.
