#!/usr/bin/env bash
# Cluster PostgreSQL uji yang terisolasi untuk NgajiGaes.
#   data   : app/.pgdata/data (diabaikan git)
#   alamat : 127.0.0.1:54329 saja (NG_PG_PORT untuk mengganti), socket di app/.pgdata
#   sandi  : acak, tersimpan di app/.pgdata/db-password (0600). URL siap pakai di app/.pgdata/database-url
# Tidak pernah menyentuh server PostgreSQL di port 5432.
#
# Pemakaian: db-local.sh up | down | status | reset [nama_db] | destroy | createdb <nama> | url [nama_db]
#
# Bila DATABASE_URL diset ke server lain (CI/cloud, bukan 127.0.0.1:54329 dan bukan localhost:5432),
# `up` tidak menjalankan initdb dan hanya memverifikasi bahwa URL itu bisa dipakai.
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PGROOT="$APP_DIR/.pgdata"
DATA="$PGROOT/data"
PORT="${NG_PG_PORT:-54329}"
SUPERUSER="ngajigaes"
DEFAULT_DBS=(ngajigaes_test ngajigaes_dev)

die() { echo "db-local: $*" >&2; exit 1; }
info() { echo "db-local: $*"; }

# ---------- cari biner PostgreSQL: PATH, pg_config, /usr/lib/postgresql/*, baru Homebrew ----------
has_bins() { [ -x "$1/initdb" ] && [ -x "$1/pg_ctl" ] && [ -x "$1/postgres" ]; }

find_bindir() {
  local d p
  if p="$(command -v initdb 2>/dev/null)"; then
    d="$(cd "$(dirname "$p")" && pwd -P)"
    has_bins "$d" && { echo "$d"; return 0; }
    d="$(dirname "$p")"; has_bins "$d" && { echo "$d"; return 0; }
  fi
  if command -v pg_config >/dev/null 2>&1; then
    d="$(pg_config --bindir 2>/dev/null || true)"
    [ -n "$d" ] && has_bins "$d" && { echo "$d"; return 0; }
  fi
  for d in $(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | { sort -V -r 2>/dev/null || sort -r; }); do
    has_bins "$d" && { echo "$d"; return 0; }
  done
  for d in /opt/homebrew/opt/postgresql@*/bin /opt/homebrew/bin /usr/local/opt/postgresql@*/bin /usr/local/bin; do
    [ -d "$d" ] && has_bins "$d" && { echo "$d"; return 0; }
  done
  return 1
}

need_bins() {
  BIN="$(find_bindir)" || die "initdb/pg_ctl tidak ditemukan. Pasang PostgreSQL (14+):
    macOS : brew install postgresql@14
    Linux : sudo apt install postgresql   (biner ada di /usr/lib/postgresql/<versi>/bin)
  atau arahkan DATABASE_URL ke server uji yang sudah ada (bukan localhost:5432)."
  PSQL="$BIN/psql"
  [ -x "$PSQL" ] || PSQL="$(command -v psql 2>/dev/null || true)"
  [ -n "$PSQL" ] || die "psql tidak ditemukan di $BIN maupun PATH (apt: postgresql-client)."
}

# ---------- mode server eksternal ----------
# Mengisi EXT_HOST/EXT_PORT dari DATABASE_URL; return 0 bila URL menunjuk server selain cluster lokal ini.
external_url() {
  local url="${DATABASE_URL:-}" rest hostport
  [ -n "$url" ] || return 1
  rest="${url#*://}"; rest="${rest#*@}"; hostport="${rest%%/*}"; hostport="${hostport%%\?*}"
  EXT_HOST="${hostport%%:*}"; EXT_PORT=5432
  [[ "$hostport" == *:* ]] && EXT_PORT="${hostport##*:}"
  if { [ "$EXT_HOST" = "127.0.0.1" ] || [ "$EXT_HOST" = "localhost" ]; } && [ "$EXT_PORT" = "$PORT" ]; then
    return 1   # cluster lokal ini
  fi
  if { [ "$EXT_HOST" = "127.0.0.1" ] || [ "$EXT_HOST" = "localhost" ] || [ -z "$EXT_HOST" ] || [ "$EXT_HOST" = "[::1]" ]; } \
     && [ "$EXT_PORT" = "5432" ] && [ "${NG_ALLOW_LOCAL_5432:-}" != "1" ]; then
    die "DATABASE_URL menunjuk PostgreSQL lokal di port 5432 (milik pengguna). Hapus variabel itu agar cluster uji sendiri (port $PORT) dipakai,
  atau set NG_ALLOW_LOCAL_5432=1 bila server itu memang disiapkan khusus untuk uji."
  fi
  return 0
}

# ---------- cluster lokal ----------
pass_file="$PGROOT/db-password"
url_file="$PGROOT/database-url"

pw() { cat "$pass_file"; }
psql_admin() { PGPASSWORD="$(pw)" "$PSQL" -X -q -v ON_ERROR_STOP=1 -h 127.0.0.1 -p "$PORT" -U "$SUPERUSER" "$@"; }
db_url() { echo "postgres://$SUPERUSER:$(pw)@127.0.0.1:$PORT/${1:-ngajigaes_test}"; }

# initdb menolak root. Bila root dan ada pengguna "postgres", jalankan sebagai pengguna itu.
pgrun() {
  if [ "$(id -u)" = "0" ]; then
    id postgres >/dev/null 2>&1 || die "Berjalan sebagai root dan pengguna 'postgres' tidak ada. Jalankan sebagai pengguna biasa atau pakai DATABASE_URL."
    chown -R postgres "$PGROOT" 2>/dev/null || true
    if command -v runuser >/dev/null 2>&1; then runuser -u postgres -- "$@"; else su postgres -s /bin/bash -c "$(printf '%q ' "$@")"; fi
  else
    "$@"
  fi
}

is_running() { [ -f "$DATA/postmaster.pid" ] && pgrun "$BIN/pg_ctl" -D "$DATA" status >/dev/null 2>&1; }

init_cluster() {
  [ -f "$DATA/PG_VERSION" ] && return 0
  info "membuat cluster baru di $DATA"
  mkdir -p "$PGROOT"; chmod 700 "$PGROOT"
  ( umask 077; LC_ALL=C head -c 64 /dev/urandom | od -An -tx1 | tr -d ' \n' | cut -c1-32 > "$pass_file" )
  chmod 600 "$pass_file"
  [ "$(id -u)" = "0" ] && chown -R postgres "$PGROOT" 2>/dev/null || true
  pgrun "$BIN/initdb" -D "$DATA" -U "$SUPERUSER" -E UTF8 --no-locale \
    --auth-host=scram-sha-256 --auth-local=scram-sha-256 --pwfile="$pass_file" >/dev/null
  local sockdir="$PGROOT"
  # batas panjang path socket unix (~103 byte)
  if [ "${#PGROOT}" -gt 80 ]; then sockdir="${TMPDIR:-/tmp}/ngajigaes-pg-$(id -u)"; mkdir -p "$sockdir"; chmod 700 "$sockdir"; fi
  cat >> "$DATA/postgresql.conf" <<CONF

# --- NgajiGaes: cluster uji terisolasi (data bisa dibuang) ---
listen_addresses = '127.0.0.1'
port = $PORT
unix_socket_directories = '$sockdir'
max_connections = 100
shared_buffers = 128MB
fsync = off
synchronous_commit = off
full_page_writes = off
log_min_messages = warning
CONF
}

start_cluster() {
  if is_running; then info "cluster sudah berjalan (port $PORT)"; return 0; fi
  # pastikan port tidak dipakai proses lain
  if (exec 3<>"/dev/tcp/127.0.0.1/$PORT") 2>/dev/null; then
    die "port $PORT sudah dipakai proses lain. Ganti dengan NG_PG_PORT=<port> atau hentikan proses itu."
  fi
  pgrun "$BIN/pg_ctl" -D "$DATA" -l "$PGROOT/postgres.log" -w -t 60 start >/dev/null || { tail -n 20 "$PGROOT/postgres.log" >&2 || true; die "gagal menjalankan cluster"; }
}

ensure_dbs() {
  local d
  for d in "${DEFAULT_DBS[@]}" "$@"; do
    if [ "$(psql_admin -d postgres -tAc "select 1 from pg_database where datname = '$d'")" != "1" ]; then
      psql_admin -d postgres -c "create database $d" >/dev/null
      info "database $d dibuat"
    fi
  done
  ( umask 077; db_url ngajigaes_test > "$url_file" )
}

valid_name() { [[ "$1" =~ ^[a-z][a-z0-9_]{0,62}$ ]] || die "nama database tidak valid: $1"; }

cmd="${1:-}"; shift || true
case "$cmd" in
  up)
    if external_url; then
      info "memakai server dari DATABASE_URL ($EXT_HOST:$EXT_PORT); initdb dilewati."
      info "pastikan databasenya sudah ada, lalu jalankan: npm run db:migrate"
      exit 0
    fi
    need_bins
    init_cluster
    start_cluster
    ensure_dbs
    info "siap: $(db_url ngajigaes_test | sed -E 's#(://[^:]+:)[^@]+@#\1***@#')"
    info "URL lengkap: scripts/db-local.sh url  (juga di .pgdata/database-url)"
    ;;
  down)
    if external_url; then info "DATABASE_URL menunjuk server eksternal; tidak ada yang dihentikan."; exit 0; fi
    need_bins
    if [ -f "$DATA/PG_VERSION" ] && is_running; then
      pgrun "$BIN/pg_ctl" -D "$DATA" -m fast -w stop >/dev/null
      info "cluster dihentikan"
    else
      info "cluster tidak berjalan"
    fi
    ;;
  status)
    if external_url; then info "server eksternal dari DATABASE_URL ($EXT_HOST:$EXT_PORT)"; exit 0; fi
    need_bins
    if [ -f "$DATA/PG_VERSION" ] && is_running; then info "berjalan di 127.0.0.1:$PORT ($BIN)"; else info "tidak berjalan"; exit 3; fi
    ;;
  url)
    if external_url; then echo "$DATABASE_URL"; exit 0; fi
    [ -f "$pass_file" ] || die "cluster belum dibuat. Jalankan: npm run db:up"
    db_url "${1:-ngajigaes_test}"
    ;;
  createdb)
    name="${1:-}"; [ -n "$name" ] || die "pemakaian: db-local.sh createdb <nama>"; valid_name "$name"
    external_url && die "createdb hanya untuk cluster lokal."
    need_bins; is_running || die "cluster belum berjalan (npm run db:up)"
    ensure_dbs "$name"
    ;;
  reset)
    name="${1:-ngajigaes_test}"; valid_name "$name"
    if external_url; then
      need_bins
      "$PSQL" -X -q -v ON_ERROR_STOP=1 "$DATABASE_URL" -c "drop schema if exists public cascade; create schema public;" >/dev/null
      info "skema public pada server eksternal dikosongkan"; exit 0
    fi
    need_bins; is_running || die "cluster belum berjalan (npm run db:up)"
    psql_admin -d postgres -c "drop database if exists $name with (force)" >/dev/null
    psql_admin -d postgres -c "create database $name" >/dev/null
    info "database $name dikosongkan. Lanjut: npm run db:migrate && npm run db:seed:test"
    ;;
  destroy)
    external_url && die "destroy hanya untuk cluster lokal."
    need_bins
    if [ -f "$DATA/PG_VERSION" ] && is_running; then pgrun "$BIN/pg_ctl" -D "$DATA" -m immediate -w stop >/dev/null; fi
    rm -rf "$DATA" "$pass_file" "$url_file" "$PGROOT/postgres.log"
    info "cluster dihapus"
    ;;
  *)
    sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'
    exit 2
    ;;
esac
