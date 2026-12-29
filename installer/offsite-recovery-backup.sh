#!/usr/bin/env bash
# Encrypted offsite copies for the panel or a drained, stopped compute node.
# Requires age, rsync, ssh; the recipient's private key stays on a recovery host.
set -euo pipefail
umask 077
[[ "$(id -u)" == 0 ]] || { echo "Run using sudo" >&2; exit 1; }
[[ $# -eq 4 ]] || { echo "Usage: $0 panel|node AGE_PUBLIC_RECIPIENT user@backup-host /absolute/backup/path" >&2; exit 2; }
mode=$1 recipient=$2 destination=$3 remote_dir=$4
[[ "$mode" == panel || "$mode" == node ]] || exit 2
[[ "$recipient" =~ ^age1[0-9a-z]+$ ]] || { echo "Provide an age public recipient, not a private key" >&2; exit 2; }
[[ "$destination" =~ ^[A-Za-z_][A-Za-z0-9_-]*@[A-Za-z0-9][A-Za-z0-9.-]*$ && "$remote_dir" =~ ^/[A-Za-z0-9_./-]+$ && "$remote_dir" != / && "$remote_dir" != *..* ]] || { echo "Invalid offsite SSH destination" >&2; exit 2; }
for cmd in age rsync ssh sha256sum tar; do command -v "$cmd" >/dev/null || { echo "Missing dependency: $cmd" >&2; exit 1; }; done
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
stamp=$(date -u +%Y%m%dT%H%M%SZ)
host=$(hostname | tr -cd 'a-zA-Z0-9_-')
[[ -n "$host" ]] || host=nimbus
name="$mode-$host-$stamp"
if [[ "$mode" == panel ]]; then
  bash "$(dirname "$0")/backup.sh" "$work"
  shopt -s nullglob
  archives=("$work"/nimbus-control-plane-*.tar.gz)
  [[ ${#archives[@]} -eq 1 ]] || { echo "Unexpected control-plane backup result" >&2; exit 1; }
  archive=${archives[0]}
  (cd "$work" && sha256sum -c "$(basename "$archive").sha256")
else
  command -v docker >/dev/null || exit 1
  # Do not claim consistency while a node agent or workload can still write.
  state=$(systemctl show nimbus-agent -p ActiveState --value)
  [[ "$state" == inactive ]] || { echo "Stop the node agent AFTER gracefully stopping workloads and draining the node" >&2; exit 1; }
  running=$(docker ps --format '{{.Names}}')
  if grep -q '^nimbus-' <<< "$running"; then echo "Nimbus workloads still running; aborting backup" >&2; exit 1; fi
  [[ -d /var/lib/nimbus/services && -d /etc/nimbus ]] || { echo "Expected Nimbus data/config directories missing" >&2; exit 1; }
  archive="$work/node-data.tar.gz"
  # The service data directory may be a separate mount. Read it as its own root.
  tar --acls --xattrs --numeric-owner --one-file-system -C /var/lib/nimbus -czf "$archive" .
  tar --acls --xattrs --numeric-owner -C /etc -czf "$work/node-config.tar.gz" nimbus
  (cd "$work" && sha256sum node-data.tar.gz node-config.tar.gz > NODE-SHA256SUMS)
  tar -C "$work" -cf "$work/node-bundle.tar" node-data.tar.gz node-config.tar.gz NODE-SHA256SUMS
  archive="$work/node-bundle.tar"
fi
# Only encrypted bytes and a public checksum leave the machine.
age -r "$recipient" -o "$work/$name.age" "$archive"
(cd "$work" && sha256sum "$name.age" > "$name.age.sha256")
rsync -a --protect-args -e 'ssh -o BatchMode=yes -o StrictHostKeyChecking=yes' -- "$work/$name.age" "$work/$name.age.sha256" "$destination:$remote_dir/"
echo "Encrypted backup transferred. Verify the checksum on the recovery host and regularly test an isolated restore."
