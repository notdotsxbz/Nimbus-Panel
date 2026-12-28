#!/usr/bin/env bash
# Test the generated vhost with a real local Nginx process, no root or TLS needed.
set -euo pipefail
cd "$(dirname "$0")/.."
tmp="$(mktemp -d)"
cleanup() {
  if [[ -s "$tmp/nginx.pid" ]]; then nginx -p "$tmp/" -c "$tmp/nginx.conf" -s quit >/dev/null 2>&1 || true; fi
  rm -rf "$tmp"
}
trap cleanup EXIT
mkdir -p "$tmp/www"
cp installer/status-site/{index.html,status.css,status.js} "$tmp/www/"
cp apps/web/public/icon.svg "$tmp/www/icon.svg"
port="$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()')"
{
  printf 'pid %s/nginx.pid;\nerror_log %s/error.log;\nevents {}\nhttp {\n' "$tmp" "$tmp"
  printf 'access_log off;\nclient_body_temp_path %s/body;\nproxy_temp_path %s/proxy;\nfastcgi_temp_path %s/fastcgi;\nuwsgi_temp_path %s/uwsgi;\nscgi_temp_path %s/scgi;\n' "$tmp" "$tmp" "$tmp" "$tmp" "$tmp"
  printf 'limit_req_zone $binary_remote_addr zone=nimbus_status_read:1m rate=10r/s;\n'
  sed -n '/<<.NGINX.$/,/^NGINX$/p' installer/enable-status-site.sh | sed '1d;$d' | sed "s|listen 80;|listen 127.0.0.1:$port;|;s|/var/www/nimbus-public-status|$tmp/www|g"
  printf '}\n'
} > "$tmp/nginx.conf"
nginx -t -p "$tmp/" -c "$tmp/nginx.conf"
nginx -p "$tmp/" -c "$tmp/nginx.conf"
base="http://127.0.0.1:$port"
curl -fsS "$base/" | grep -Fq '<title>Service Status'
curl -fsSI "$base/" | grep -Eq '^HTTP/[0-9.]+ 200'
curl -fsS "$base/status.css" >/dev/null
curl -fsS "$base/status.js" >/dev/null
curl -fsS "$base/icon.svg" | grep -Fq "<svg"
[[ "$(curl -sS -o /dev/null -w '%{http_code}' "$base/login")" == 404 ]]
[[ "$(curl -sS -o /dev/null -w '%{http_code}' "$base/api/v1/operations/templates")" == 404 ]]
echo 'Real Nginx public status homepage and assets passed.'
