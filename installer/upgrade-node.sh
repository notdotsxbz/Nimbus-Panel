#!/usr/bin/env bash
# Upgrade an already enrolled compute node, preserving credentials, TLS and service data.
set -euo pipefail
[ "$(id -u)" -eq 0 ] || { echo "Run with sudo"; exit 1; }
systemctl cat nimbus-agent.service >/dev/null 2>&1 || { echo "No enrolled nimbus-agent service on this machine"; exit 1; }
test -s /etc/nimbus/agent-token && test -s /etc/nimbus/node-id || { echo "Existing node credentials missing; use the enrollment workflow"; exit 1; }
command -v go >/dev/null || { echo "Go 1.22+ is required; install it before upgrading"; exit 1; }
command -v git >/dev/null || { echo "Git is required"; exit 1; }
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
git clone --depth 1 --branch main https://github.com/notdotsxbz/Nimbus-Panel.git "$work/repo"
(cd "$work/repo/apps/node-agent" && go test ./... && go build -o "$work/nimbus-agent" .)
test -x /usr/local/bin/nimbus-agent
backup="/usr/local/bin/nimbus-agent.backup.$(date +%Y%m%d%H%M%S)"
cp -a /usr/local/bin/nimbus-agent "$backup"
install -m 0755 "$work/nimbus-agent" /usr/local/bin/nimbus-agent.new
mv -f /usr/local/bin/nimbus-agent.new /usr/local/bin/nimbus-agent
if systemctl restart nimbus-agent && sleep 3 && systemctl is-active --quiet nimbus-agent; then
  echo "Node agent updated. Verify heartbeat and service operations in the panel."
else
  echo "Agent failed to start; restoring previous executable."
  install -m 0755 "$backup" /usr/local/bin/nimbus-agent.rollback
  mv -f /usr/local/bin/nimbus-agent.rollback /usr/local/bin/nimbus-agent
  systemctl restart nimbus-agent
  exit 1
fi
