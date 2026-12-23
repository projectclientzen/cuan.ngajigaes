# Di-source oleh backup-offsite.sh dan restore-offsite.sh.
# Bucket R2 dipakai bersama aplikasi lain (KEPUTUSAN-B1-B5.md, 23 Des 2026): tolak root bucket dan awalan di luar cuan-dashboard/.
periksa_tujuan() {
  local re='^[A-Za-z0-9_-]+:[^/]+/cuan-dashboard/[A-Za-z0-9_-]+(/[A-Za-z0-9_-]+)*/?$'
  [[ "$1" =~ $re ]] || { echo "OFFSITE_REMOTE ditolak: harus remote:bucket/cuan-dashboard/<nama> (sekarang: $1)" >&2; return 1; }
}
