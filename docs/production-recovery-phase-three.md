# Recovery, quotas and guided migration

## No additional database

MongoDB remains the control-plane store. The file recycle bin uses node-local storage. A separate backup host or independently administered file storage is needed for actual offsite disaster recovery. Independent monitoring can run on a second machine or GitHub Actions. A local copy on the same VPS is not disaster recovery.

## Quotas (opt-in, real kernel enforcement)

This agent supports XFS project quotas on a **dedicated** Nimbus data filesystem mounted at the configured data directory (normally /var/lib/nimbus), with project quota enforcement enabled and xfsprogs installed. The Docker storage driver must also support container layer size limits. Have a system administrator create and verify the dedicated filesystem before enabling quotas; never format an existing node automatically. Reserve the filesystem exclusively for Nimbus-managed project IDs. Preserve the root-owned quota-registry directory in every backup. Do not delete or reuse project IDs.

Set NIMBUS_REQUIRE_DISK_QUOTA=true in the nimbus-agent systemd environment after preparing the filesystem and restart the agent. New installations and software upgrades will refuse to proceed unless the project hard limit is verified and Docker accepts the storage size option. The data and file recycle directory share one project; container writable layer has a separate limit and logs are bounded. This does not automatically retrofit an existing container; stage and verify recreation first. Backups, image layers and filesystem metadata consume additional node space. Run a staging test that exceeds the configured quota before relying on it. The node details display capability status, not proof that every old container is limited.

Reference: https://man7.org/linux/man-pages/man8/xfs_quota.8.html

## Guided migration

Suspend the service, then choose a healthy destination in Admin → Services → Node migration. Custom addresses and local backup records must be resolved first. The panel locks the service until cancellation or verification. Transfer the service data and file recycle directories with trusted SSH, preserving ownership, modes, symlinks, hardlinks and extended attributes. For example, from an authorized root shell on the source:
```bash
# Replace placeholders, verify the target host key, and create the target parent directories first.
rsync -aHAX --numeric-ids --one-file-system /var/lib/nimbus/services/SERVICE_ID/ root@TARGET:/var/lib/nimbus/services/SERVICE_ID/
rsync -aHAX --numeric-ids --one-file-system /var/lib/nimbus/file-recycle/SERVICE_ID/ root@TARGET:/var/lib/nimbus/file-recycle/SERVICE_ID/
```
Never run the second command if the source recycle directory does not exist. Don't use --delete; never overwrite data from an unrelated service. The destination service container must not exist. On quota-enabled destination nodes prepare storage with your administrator before copying.
The panel compares path, owner, mode, regular-file content and symlink target manifests, with bounded verification time. This does not independently verify ACLs, xattrs or hardlink topology. Special files and nested filesystems require manual migration. If verified, the service assignment switches to the destination in a retry-install state; the original stopped container, data and network ports are preserved. Retry the installation on the destination, validate actual application data and only then finalize source cleanup. Finalization removes source containers and frees source allocations, not source data. The administrator must verify retained source data and clean it up independently. Migration does not move database volumes outside /data or Docker container writable layers. Use only applications whose persistent state is entirely in the service data directory. No live or automatic transfer claim.

## Offsite backup

Install age and rsync on the source; generate an age key on a separate recovery machine and keep its private key offline. Set up an authorized SSH backup endpoint with a verified host key. Run:
```bash
sudo bash installer/offsite-recovery-backup.sh panel AGE_PUBLIC_RECIPIENT backupuser@BACKUP_HOST /backups/nimbus
# Node variant: drain node and gracefully stop all services, then stop agent BEFORE running.
sudo bash installer/offsite-recovery-backup.sh node AGE_PUBLIC_RECIPIENT backupuser@BACKUP_HOST /backups/nimbus
```
The panel mode uses the current control-plane database/configuration backup. The node mode refuses while the agent or a Nimbus container is running and backs up /var/lib/nimbus and /etc/nimbus. Local staging requires enough free disk; schedule consistent backups and monitor failures. On recovery host, verify the encrypted checksum and decrypt with the separate age private key. Validate node internal NODE-SHA256SUMS after extracting the bundle in an isolated environment. For panel archive follow installer/recovery.sh. Restore node data into a dedicated isolated recovery host with correct ownership and quota configuration, recreate service containers from the control plane and test application recovery. Never restore a node's original agent credentials into a second concurrently connected node. Offsite destination, scheduling, retention policy and recovery drills require administrator setup.

## Independent monitoring

Run installer/external-uptime-monitor.sh on a second machine with a periodic scheduler and alarm delivery. Hosting the monitor on the same VPS cannot detect whole-VPS outages independently.

Alternatively, the opt-in Independent status probe workflow runs on hosted GitHub infrastructure, hourly at minute 17. After merging, set repository Actions variable NIMBUS_EXTERNAL_MONITOR_ENABLED to true and enable Actions failure notifications; run the workflow manually to confirm. It checks the public status HTML and public JSON endpoint and fails on an outage or invalid response. No panel credentials are used. Scheduled runs can be delayed, and private repositories share the account's Actions compute allowance; review the quota first. This is not a guaranteed real-time monitor.
