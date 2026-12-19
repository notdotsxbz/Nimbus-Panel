# Virtualization and optional security features

This is an independent Nimbus implementation; it does not import ALPM source or replace the existing Docker hosting endpoints.

## Configure Proxmox

Set these variables in the control-plane environment (keep credentials private):
- PROXMOX_URL: HTTPS origin of a Proxmox VE cluster endpoint, including its port.
- PROXMOX_NODE: one explicit cluster node name.
- PROXMOX_API_TOKEN: token in user@realm!token=secret format; use least privilege, a dedicated pool, and restrict token rights to the relevant VM and template paths. Do not use root.
- PROXMOX_CA_PEM: optional trusted CA in PEM (escaped newline accepted) for the cluster's certificate. TLS validation remains enabled.
- PROXMOX_TEMPLATE_IDS: comma-separated approved QEMU template VM IDs.

Admin → Virtual Machines: assign an existing KVM VM or clone a full VM from an approved OS template. Configure cloud-init and unique IP/network configuration in the Proxmox templates and verify guest connectivity. Customers use Dashboard → Virtual Machines. The existing Docker allocation system is separate. Initial provider is single node; do not move assigned VMs without reconciling the panel. No LXC support.

A VM clone returns an asynchronous task, not a successful installation. Inspect the VM in the panel to reconcile the task. If the request fails, retain its record/ID and reconcile it in Proxmox; do not blindly retry or attach to another owner's VM. CPU core/RAM editing requires a stopped VM. OS replacement clones onto a new VMID, preserves prior CPU/RAM settings and retains the old VM and its disk for administrator recovery. Disk size, network configuration, credentials and guest OS availability must be reviewed; this is not in-place disk reinstall. The panel never destroys the old VM.

Console: same-origin HTTPS with HTTP Upgrade forwarding to /api/v1/vm-console; keep Proxmox private. The panel issues a short-lived one-use console nonce, rechecks the session cookie and ownership, and proxies binary traffic using server-side credentials. Verify this against your actual Proxmox version (VNC tickets differ by version). No host shell is exposed. VM history uses native Proxmox RRD samples. Docker history samples a bounded rotating batch of containers in the background, stores up to 30 days, and has no retroactive data.

## Discord MFA

Set DISCORD_MFA_BOT_TOKEN in the panel environment; use your own Discord bot, not a user token. The bot must be able to deliver direct messages. Users enroll with a recent Nimbus session and confirm a one-time DM code to prove access to the Discord account; enabling/disabling revokes existing sessions. Sign-in requires a primary Firebase/local credential plus the Discord DM code. Challenges expire after five minutes, have five attempts, and are single-use. No simulation mode. Discord DM delivery is not guaranteed; arrange an administrator-assisted account recovery procedure before enabling for production owners. The UI prompts for an OTP once after first-factor login. This is optional, not phishing-resistant MFA.

## External keys

Admin → API Keys: create an expiring scoped token, copy it once and store securely. Only the SHA-256 digest is stored. Tokens are limited to explicit /api/v1/external endpoints, cannot authenticate general panel routes, and are invalidated on key revocation or session-version change. Keys grant operator access across workloads for their selected scopes.
- GET /api/v1/external/services (services:read)
- POST /api/v1/external/services/:id/power/:action (services:power; start, stop, restart only)
- GET /api/v1/external/virtual-machines (virtual-machines:read)

Send x-nimbus-api-key in the HTTP header. Billing automation, provisioning endpoints, key CIDR policies, multi-node VM management and full firmware/disk hardware editing require further implementation. 

Before deploying: run all CI checks, then test with a disposable Proxmox template and actual Discord bot. Verify isolation across two separate users, replays, expired keys, concurrent provisioning, VNC session handling, rollback and recovery. CI without these providers cannot verify live provider behavior.