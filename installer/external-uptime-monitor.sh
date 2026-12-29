#!/usr/bin/env bash
# Run on a SEPARATE host. The exit code is suitable for systemd/cron alerting.
set -euo pipefail
[[ $# -ge 1 ]] || { echo "Usage: $0 https://panel.example/ https://status.example/api/v1/operations/status" >&2; exit 2; }
failed=0
for url in "$@"; do
  [[ "$url" =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?/[^[:space:]]*$ ]] || { echo "Invalid HTTPS monitor URL" >&2; exit 2; }
  # No cookies, credentials, redirects or TLS verification bypasses.
  if result=$(curl --silent --show-error --connect-timeout 4 --max-time 12 --proto '=https' --output /dev/null --write-out '%{http_code} %{time_total}' "$url"); then
    read -r code elapsed <<< "$result"
    if [[ "$code" =~ ^2[0-9][0-9]$ ]]; then state=up; else state=unexpected_http; failed=1; fi
  else
    code=000; elapsed=0; state=unreachable; failed=1
  fi
  printf '%s %s %s HTTP=%s seconds=%s\n' "$(date -u +%FT%TZ)" "$url" "$state" "$code" "$elapsed"
done
exit "$failed"
