#!/usr/bin/env bash
# Installs a dedicated, read-only status vhost. Does not edit the panel vhost.
set -euo pipefail
DOMAIN=status.qubixhost.cyou
ASSETS="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/status-site" && pwd)"
WEBROOT=/var/www/nimbus-public-status
CONF=/etc/nginx/sites-available/nimbus-public-status
ENABLED=/etc/nginx/sites-enabled/nimbus-public-status
LIMITS=/etc/nginx/conf.d/nimbus-public-status-limit.conf
if [[ $EUID -ne 0 ]]; then echo "Run with sudo." >&2; exit 1; fi
if ! command -v nginx >/dev/null || ! systemctl is-active --quiet nginx; then
  echo "A running Nginx installation is required." >&2; exit 1
fi
nginx -t
# Do not overwrite any existing unmanaged vhost, symlink, or rate configuration.
if [[ -e "$CONF" || -L "$CONF" ]]; then
  if [[ ! -f "$CONF" ]] || ! grep -Fq '# Nimbus managed public status' "$CONF"; then
    echo "Existing unmanaged status config: $CONF" >&2; exit 1
  fi
else
  if nginx -T 2>/dev/null | grep -E '^[[:space:]]*server_name[[:space:]]' | grep -Fq "$DOMAIN"; then
    echo "A vhost for $DOMAIN already exists; review it before installing." >&2; exit 1
  fi
fi
if [[ -e "$ENABLED" || -L "$ENABLED" ]]; then
  if [[ ! -L "$ENABLED" || "$(readlink -f "$ENABLED")" != "$CONF" ]]; then
    echo "Existing unmanaged enabled status config: $ENABLED" >&2; exit 1
  fi
fi
if [[ -e "$LIMITS" || -L "$LIMITS" ]]; then
  if [[ ! -f "$LIMITS" ]] || ! grep -Fxq 'limit_req_zone $binary_remote_addr zone=nimbus_status_read:1m rate=10r/s;' "$LIMITS"; then
    echo "Existing unmanaged rate config: $LIMITS" >&2; exit 1
  fi
fi
install -d -m 0755 "$WEBROOT"
for f in index.html status.css status.js; do install -m 0644 "$ASSETS/$f" "$WEBROOT/$f"; done
install -m 0644 "$ASSETS/../../apps/web/public/icon.svg" "$WEBROOT/icon.svg"
created_conf=0; created_link=0; created_limits=0; backup_conf=""
rollback(){
  if [[ -n "$backup_conf" ]]; then cp -a "$backup_conf" "$CONF"; fi
  if [[ $created_link == 1 ]]; then rm -f "$ENABLED"; fi
  if [[ $created_conf == 1 ]]; then rm -f "$CONF"; fi
  if [[ $created_limits == 1 ]]; then rm -f "$LIMITS"; fi
}
trap 'rollback' ERR
if [[ ! -e "$LIMITS" ]]; then
  printf '%s\n' 'limit_req_zone $binary_remote_addr zone=nimbus_status_read:1m rate=10r/s;' > "$LIMITS"
  created_limits=1
fi
if [[ ! -e "$CONF" ]]; then
  cat > "$CONF" <<'NGINX'
# Nimbus managed public status
server {
    listen 80;
    server_name status.qubixhost.cyou;
    server_tokens off;
    add_header X-Content-Type-Options nosniff always;
    add_header X-Frame-Options DENY always;
    add_header Referrer-Policy no-referrer always;
    add_header Cache-Control "no-store" always;
    add_header Content-Security-Policy "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' https: data:; media-src 'self' https:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'" always;
    location = / {
        limit_except GET { deny all; }
        default_type text/html;
        root /var/www/nimbus-public-status;
        try_files /index.html =404;
    }
    location = /status { return 308 /; }
    location = /icon.svg {
        limit_except GET { deny all; }
        default_type image/svg+xml;
        alias /var/www/nimbus-public-status/icon.svg;
    }
    location = /status.css {
        limit_except GET { deny all; }
        default_type text/css;
        alias /var/www/nimbus-public-status/status.css;
    }
    location = /status.js {
        limit_except GET { deny all; }
        default_type application/javascript;
        alias /var/www/nimbus-public-status/status.js;
    }
    location = /api/v1/operations/status {
        limit_except GET { deny all; }
        limit_req zone=nimbus_status_read burst=30 nodelay;
        limit_req_status 429;
        proxy_connect_timeout 3s;
        proxy_read_timeout 8s;
        proxy_send_timeout 5s;
        proxy_pass http://127.0.0.1:4000/api/v1/operations/status;
        proxy_pass_request_body off;
        proxy_set_header Content-Length "";
        proxy_set_header Cookie "";
        proxy_set_header Authorization "";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_hide_header Set-Cookie;
        proxy_hide_header Cache-Control;
    }
    location / { return 404; }
}
NGINX
  created_conf=1
else
  # Upgrade only the managed blocks; preserve Certbot certificates and redirects.
  if grep -Eq '^[[:space:]]*alias /var/www/nimbus-public-status/index\.html;[[:space:]]*$' "$CONF" ||
     ! grep -Fq 'location = /icon.svg {' "$CONF" ||
     grep -Fq "connect-src 'self'; base-uri" "$CONF"; then
    backup_conf="$(mktemp /root/nimbus-status-nginx.XXXXXX)"
    cp -a "$CONF" "$backup_conf"
    sed -i 's|alias /var/www/nimbus-public-status/index.html;|root /var/www/nimbus-public-status;\n        try_files /index.html =404;|' "$CONF"
    if ! grep -Fq 'location = /icon.svg {' "$CONF"; then
      grep -Fq 'location = /status { return 308 /; }' "$CONF" || { echo "Managed status marker missing; review $CONF" >&2; false; }
      sed -i '/location = \/status { return 308 \/; }/a\    location = /icon.svg {\n        limit_except GET { deny all; }\n        default_type image/svg+xml;\n        alias /var/www/nimbus-public-status/icon.svg;\n    }' "$CONF"
    fi
    sed -i "s|connect-src 'self'; base-uri|connect-src 'self'; img-src 'self' https: data:; media-src 'self' https:; base-uri|" "$CONF"
    echo "Previous status configuration saved to $backup_conf"
  fi
fi
if [[ ! -L "$ENABLED" ]]; then
  ln -s "$CONF" "$ENABLED"
  created_link=1
fi
nginx -t
systemctl reload nginx
trap - ERR
echo "Public status installed at http://$DOMAIN/"
echo "Once DNS resolves, enable HTTPS: sudo certbot --nginx -d $DOMAIN --redirect"
echo "Repeat this installer after status-site asset updates. Existing TLS settings are preserved."
