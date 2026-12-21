#!/usr/bin/env bash
# Apply the larger upload limit to an existing stock NIMBUS nginx location.
set -euo pipefail
[[ "$(id -u)" == 0 ]] || { echo 'Run with sudo'; exit 1; }
conf=/etc/nginx/sites-available/nimbus
[[ -f "$conf" ]] || { echo "Nimbus nginx site not found: $conf; configure your reverse proxy manually."; exit 1; }
backup=$(mktemp /var/tmp/nimbus-nginx.XXXXXX)
cp -p "$conf" "$backup"
if ! python3 - "$conf" <<'PY'
import re, sys
from pathlib import Path
p=Path(sys.argv[1]); s=p.read_text()
# Only modify stock /api/ location, never unrelated websites.
pat=r'(location\s+/api/\s*\{)([^{}]*)\}'
def patch(m):
    body=m.group(2)
    for name,value in [('client_max_body_size','100m'),('proxy_read_timeout','600s')]:
        if re.search(r'\b'+name+r'\s+[^;]+;',body):
            body=re.sub(r'\b'+name+r'\s+[^;]+;',name+' '+value+';',body)
        else: body=' '+name+' '+value+';'+body
    return m.group(1)+body+'}'
out,n=re.subn(pat,patch,s)
if not n: raise SystemExit('No stock /api/ location found; update reverse proxy manually')
p.write_text(out)
PY
then cp -p "$backup" "$conf"; exit 1; fi
if ! nginx -t || ! systemctl reload nginx; then
  cp -p "$backup" "$conf"; nginx -t && systemctl reload nginx || true
  echo "Failed to apply nginx configuration; restored $backup"; exit 1
fi
echo "Nimbus API upload limit: 100 MiB; nginx backup: $backup"
