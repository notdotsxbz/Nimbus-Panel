# Backup Guide

## Layers

1. **Control plane** — `installer/backup.sh` dumps the MongoDB database + `.env`
   (with a SHA-256 sidecar and systemd unit snapshot). Schedule a nightly run after checking storage capacity and retention.
2. **Per-service snapshots** — created by the node agent (tar + sha256 checksum),
   stored locally, Google Drive or S3-compatible storage.

## Control-plane backup

```bash
sudo bash /opt/nimbus/installer/backup.sh
sudo ls -lh /var/backups/nimbus/
```

The tar bundle includes a database dump and secret-bearing .env, but not customer volumes, Nginx configuration or uploaded intro media. Back those up separately. Keep a protected encrypted off-site copy of the bundle and its checksum, and test restoring in an isolated environment. Set up independent retention and monitoring; the installer does not implement point-in-time recovery.

## Google Drive (per account)

Both administrators and customers connect their **own** Drive:

1. Backups → **Connect Google Drive** (OAuth consent — `drive.file` scope only).
2. Choose destination folder.
3. Enable daily/weekly/custom schedules with timezone-aware timing.
4. Refresh tokens are encrypted at rest (`BACKUP_TOKEN_ENCRYPTION_KEY`).

Large backups use resumable uploads; every upload ends with checksum verification.

## Snapshots

- Manual, scheduled, **pre-update** and **pre-reinstall** snapshots
- Every snapshot records size, checksum, trigger and history

## Restore

Control-plane recovery is destructive: the recovery script uses `mongorestore --drop` and expects a raw MongoDB archive, not the outer tar created by the backup script. Inspect and verify the bundle, extract and identify the database dump, and test restoration on an isolated MongoDB instance first. Do not run the recovery script on production without a maintenance plan, a fresh verified backup and confirmation of the target. The script checks a checksum sidecar if present; do not treat an absent sidecar as proof of integrity. Restoring the database does not restore service data or other omitted files.

For per-service snapshots:

Restores are **staged**: the agent extracts into a staging directory, the checksum
is verified, and only then is the service data swapped — a failed restore never
destroys existing data. Restore history is kept in the audit log.

## Integrity

Verify a control-plane backup from its backup directory: `sha256sum -c YOUR_BACKUP_FILENAME.sha256` (replace the filename with the actual sidecar).
Snapshot verification runs automatically before any restore.
