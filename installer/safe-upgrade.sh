#!/usr/bin/env bash
# Conservative source rollback; does NOT roll the database back.
set -Eeuo pipefail
umask 077
[[ "$(id -u)" == 0 ]] || { echo "Run using sudo" >&2; exit 1; }
cd /opt/nimbus
exec 9>/run/lock/nimbus-safe-upgrade.lock
flock -n 9 || { echo "Upgrade already running"; exit 1; }
git_as(){ sudo -u nimbus git "$@"; }
build(){
  sudo -u nimbus npm ci --no-audit --no-fund &&
  sudo -u nimbus npm run build &&
  if [[ -d apps/web/.next/standalone/apps/web ]]; then
    sudo -u nimbus mkdir -p apps/web/.next/standalone/apps/web/.next/static apps/web/.next/standalone/apps/web/public &&
    sudo -u nimbus cp -a apps/web/.next/static/. apps/web/.next/standalone/apps/web/.next/static/ &&
    sudo -u nimbus cp -a apps/web/public/. apps/web/.next/standalone/apps/web/public/
  fi
}
healthy(){
  for i in {1..25}; do
    if systemctl is-active --quiet nimbus-api nimbus-web &&
      systemctl is-active --quiet nimbus-api &&
      systemctl is-active --quiet nimbus-web &&
      curl -sS --max-time 3 -o /dev/null -w '%{http_code}' http://127.0.0.1:4000/api/v1/operations/status | grep -qx 200 &&
      curl -sS --max-time 3 -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/ | grep -Eq '^(2[0-9]{2}|3[0-9]{2})$'; then return 0; fi
    sleep 2
  done
  return 1
}
[[ "$(git_as branch --show-current)" == main ]] || { echo "Must be on main"; exit 1; }
[[ -z "$(git_as status --porcelain --untracked-files=no)" ]] || { echo "Tracked changes exist; refusing upgrade"; exit 1; }
git_as fetch origin main
previous=$(git_as rev-parse HEAD)
target=$(git_as rev-parse origin/main)
git_as merge-base --is-ancestor "$previous" "$target" || { echo "Not a fast-forward"; exit 1; }
[[ "$previous" != "$target" ]] || { echo "Already up to date"; exit 0; }
# Backup must succeed BEFORE stopping services or changing code.
bash installer/backup.sh
rollback(){
  trap - ERR
  echo "Upgrade failed; rebuilding previous release $previous" >&2
  systemctl stop nimbus-web nimbus-api || true
  if git_as reset --hard "$previous" && build && systemctl start nimbus-api nimbus-web && healthy; then
    echo "Previous release is healthy. Database backup retained, not restored." >&2
  else
    echo "Rollback failed; manual recovery needed. See /var/backups/nimbus." >&2
  fi
  exit 1
}
trap rollback ERR
systemctl stop nimbus-web nimbus-api
git_as merge --ff-only "$target"
build
systemctl start nimbus-api nimbus-web
healthy
trap - ERR
echo "Upgrade healthy: $target"
