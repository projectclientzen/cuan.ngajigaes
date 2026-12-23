#!/usr/bin/env bash
# Menyiapkan folder kerja latihan lokal di LUAR repositori: sertifikat self-signed, kunci age sekali pakai, env staging/ops berisi
# rahasia acak. Tidak ada yang ditulis ke repositori. Kunci pribadi hanya ada di $LATIHAN_DIR/kunci dan dibuang bersama folder itu.
#   LATIHAN_DIR=/tmp/ngajigaes-latihan ./siapkan.sh
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; deploy="$(cd "$here/.." && pwd)"
W="${LATIHAN_DIR:?set LATIHAN_DIR ke folder di luar repositori}"
case "$(cd "$(dirname "$W")" && pwd)/$(basename "$W")" in "$(cd "$deploy/.." && pwd)"/*) echo "LATIHAN_DIR tidak boleh di dalam repositori" >&2; exit 1;; esac
HOST="${STAGING_HOST:-staging.contoh.test}"
mkdir -p "$W/certs" "$W/kunci" "$W/hasil"; chmod 700 "$W/kunci"
"$deploy/scripts/gen-selfsigned.sh" "$HOST" "$W/certs"
if [ ! -e "$W/kunci/pribadi.txt" ]; then
  age-keygen -o "$W/kunci/pribadi.txt" 2>"$W/kunci/pub.txt"; chmod 600 "$W/kunci/pribadi.txt"
fi
PUB="$(grep -o 'age1[0-9a-z]*' "$W/kunci/pub.txt" | head -1)"
pg="$(openssl rand -hex 32)"; ak="AK$(openssl rand -hex 8)"; sk="$(openssl rand -hex 24)"
umask 077
sed -e "s#GANTI_hex_acak_32_byte#$pg#g" \
    -e "s#GANTI_sandi_peran_migrate#$(openssl rand -hex 32)#" \
    -e "s#GANTI_sandi_peran_app#$(openssl rand -hex 32)#" \
    -e "s#GANTI_sandi_peran_worker#$(openssl rand -hex 32)#" \
    -e "s#^STAGING_HOST=.*#STAGING_HOST=$HOST#" \
    -e "s#^SESSION_SECRET=.*#SESSION_SECRET=$(openssl rand -base64 48 | tr -d '\n')#" \
    -e "s#^MFA_ENCRYPTION_KEY=.*#MFA_ENCRYPTION_KEY=$(openssl rand -base64 32 | tr -d '\n')#" \
    -e "s#^IDENTITY_KEY=.*#IDENTITY_KEY=$(openssl rand -base64 48 | tr -d '\n')#" \
    "$deploy/env.staging.example" > "$W/env.staging"
sed -e "s#^AGE_RECIPIENT=.*#AGE_RECIPIENT=$PUB#" \
    -e "s#^OFFSITE_REMOTE=.*#OFFSITE_REMOTE=offsite:ngajigaes-backup/cuan-dashboard/staging#" \
    -e "s#^RCLONE_CONFIG_OFFSITE_ENDPOINT=.*#RCLONE_CONFIG_OFFSITE_ENDPOINT=http://offsite:9000#" \
    -e "s#^RCLONE_CONFIG_OFFSITE_ACCESS_KEY_ID=.*#RCLONE_CONFIG_OFFSITE_ACCESS_KEY_ID=$ak#" \
    -e "s#^RCLONE_CONFIG_OFFSITE_SECRET_ACCESS_KEY=.*#RCLONE_CONFIG_OFFSITE_SECRET_ACCESS_KEY=$sk#" \
    "$deploy/env.ops.example" > "$W/env.ops"
echo "BACKUP_INTERVAL_SECONDS=${BACKUP_INTERVAL_SECONDS:-90}" >> "$W/env.ops"
echo "BACKUP_ON_START=true" >> "$W/env.ops"
chmod 600 "$W/env.staging" "$W/env.ops"
cat > "$W/dc" <<EOS
#!/usr/bin/env bash
# Pembungkus docker compose untuk latihan. Pemakaian: $W/dc <argumen compose>
export NG_ENV_FILE="$W/env.staging" NG_OPS_ENV_FILE="$W/env.ops" NG_CERT_DIR="$W/certs"
exec docker compose --env-file "$W/env.staging" --env-file "$W/env.ops" -f "$deploy/docker-compose.staging.yml" -f "$deploy/latihan/docker-compose.latihan.yml" \${EXTRA_COMPOSE:+-f "\$EXTRA_COMPOSE"} "\$@"
EOS
chmod 755 "$W/dc"
echo "siap di $W (kunci publik $PUB)"
