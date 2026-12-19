#!/usr/bin/env bash
# Sertifikat self-signed untuk LATIHAN LOKAL (tidak untuk VPS nyata; di sana pakai Let's Encrypt/certbot atau TLS otomatis Caddy).
#   gen-selfsigned.sh <host> <folder-tujuan>
set -euo pipefail
HOST="${1:?host, mis. staging.contoh.test}"; OUT="${2:?folder tujuan}"
mkdir -p "$OUT"; chmod 755 "$OUT"
openssl req -x509 -newkey rsa:2048 -nodes -days 14 -subj "/CN=$HOST" -addext "subjectAltName=DNS:$HOST" \
  -keyout "$OUT/privkey.pem" -out "$OUT/fullchain.pem" 2>/dev/null
chmod 644 "$OUT/fullchain.pem"; chmod 644 "$OUT/privkey.pem"
echo "sertifikat uji untuk $HOST di $OUT (berlaku 14 hari)"
