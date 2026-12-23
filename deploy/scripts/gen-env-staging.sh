#!/usr/bin/env bash
# Membuat deploy/env.staging dan env.ops dari contoh dengan rahasia acak. Tidak menimpa berkas yang ada. Jalankan di VPS (atau komputer pemilik).
# Hasil bermode 0600 dan sudah di .gitignore. Nilai yang butuh keputusan pemilik (domain, kunci publik age, kredensial penyimpanan) tetap GANTI_*.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
command -v openssl >/dev/null || { echo "butuh openssl" >&2; exit 1; }
[ -e env.staging ] && { echo "env.staging sudah ada; tidak ditimpa" >&2; exit 1; }
pg="$(openssl rand -hex 32)"
umask 077
sed -e "s#GANTI_hex_acak_32_byte#$pg#g" \
    -e "s#GANTI_sandi_peran_migrate#$(openssl rand -hex 32)#" \
    -e "s#GANTI_sandi_peran_app#$(openssl rand -hex 32)#" \
    -e "s#GANTI_sandi_peran_worker#$(openssl rand -hex 32)#" \
    -e "s#^SESSION_SECRET=.*#SESSION_SECRET=$(openssl rand -base64 48 | tr -d '\n')#" \
    -e "s#^MFA_ENCRYPTION_KEY=.*#MFA_ENCRYPTION_KEY=$(openssl rand -base64 32 | tr -d '\n')#" \
    -e "s#^IDENTITY_KEY=.*#IDENTITY_KEY=$(openssl rand -base64 48 | tr -d '\n')#" \
    env.staging.example > env.staging
[ -e env.ops ] || cp env.ops.example env.ops
chmod 600 env.staging env.ops
echo "dibuat: env.staging (rahasia acak) dan env.ops. Edit STAGING_HOST, AGE_RECIPIENT, OFFSITE_REMOTE dan RCLONE_CONFIG_OFFSITE_*."
grep -n "GANTI" env.staging env.ops | sed 's/=.*/=.../' | head -20
