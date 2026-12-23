#!/usr/bin/env bash
# Membuat deploy/env.staging dan env.ops dari contoh dengan rahasia acak. Tidak menimpa berkas yang ada. Jalankan di VPS (atau komputer pemilik).
# Argumen `production`: membuat env.production dan env.ops.production.
# Hasil bermode 0600 dan sudah di .gitignore. Nilai yang butuh keputusan pemilik (domain, kunci publik age, kredensial penyimpanan) tetap GANTI_*.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
target="${1:-staging}"
case "$target" in
  staging) ops=env.ops ;;
  production) ops=env.ops.production ;;
  *) echo "pakai: gen-env-staging.sh [staging|production]" >&2; exit 1 ;;
esac
command -v openssl >/dev/null || { echo "butuh openssl" >&2; exit 1; }
[ -e "env.$target" ] && { echo "env.$target sudah ada; tidak ditimpa" >&2; exit 1; }
pg="$(openssl rand -hex 32)"
umask 077
sed -e "s#GANTI_hex_acak_32_byte#$pg#g" \
    -e "s#GANTI_sandi_peran_migrate#$(openssl rand -hex 32)#" \
    -e "s#GANTI_sandi_peran_app#$(openssl rand -hex 32)#" \
    -e "s#GANTI_sandi_peran_worker#$(openssl rand -hex 32)#" \
    -e "s#^SESSION_SECRET=.*#SESSION_SECRET=$(openssl rand -base64 48 | tr -d '\n')#" \
    -e "s#^MFA_ENCRYPTION_KEY=.*#MFA_ENCRYPTION_KEY=$(openssl rand -base64 32 | tr -d '\n')#" \
    -e "s#^IDENTITY_KEY=.*#IDENTITY_KEY=$(openssl rand -base64 48 | tr -d '\n')#" \
    "env.$target.example" > "env.$target"
[ -e "$ops" ] || cp "$ops.example" "$ops"
chmod 600 "env.$target" "$ops"
echo "dibuat: env.$target (rahasia acak) dan $ops. Isi semua yang masih GANTI_*."
grep -n "GANTI" "env.$target" "$ops" | sed 's/=.*/=.../' | head -20
