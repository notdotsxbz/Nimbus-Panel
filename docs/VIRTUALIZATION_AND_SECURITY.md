# Virtualization and optional security features

This is an independent Nimbus implementation; it does not import ALPM source or replace the existing Docker hosting endpoints.

## Configure Proxmox

Set these variables in the control-plane environment (keep credentials private):
- PROXMOX_URL: HTTPS origin of a Proxmox VE cluster endpoint, including its port.
- PROXMOX_NODE: one explicit cluster node name.
- PROXMOX_API_TOKEN: token in user@realm!token=secret format; use least privilege, a dedicated pool, and restrict token rights to the relevant VM and template paths. Do not use root.
- PROXMOX_CA_PEM: optional trusted CA in PEM (escaped newline accepted) for the cluster's certificate. TLS validation remains enabled.
- PROXMOX_TEMPLATE_IDS: comma-separated approved QEMU template VM IDs.

Admin → Virtual Machines: assign an existing KVM VM or clone a full VM from an approved OS template. Configure cloud-init and unique IP/network configuration in the Proxmox templates and verify guest connectivity. Customers use Dashboard → Virtual Machines. The existing Docker allocation system is separate. The originally configured node is the template source and default destination. Optional PROXMOX_ALLOWED_NODES (comma-separated trusted node names) enables selection of other online nodes of the same cluster. Keep all assigned node names on the allowlist; do not move assigned VMs outside the panel without reconciliation. Cross-node full clones require compatible Proxmox storage and API permissions. No LXC support.

A VM clone returns an asynchronous task, not a successful installation. Inspect the VM in the panel to reconcile the task. If the request fails, retain its record/ID and reconcile it in Proxmox; do not blindly retry or attach to another owner's VM. CPU core/RAM editing requires a stopped VM. OS replacement clones onto a new VMID, preserves prior CPU/RAM settings and retains the old VM and its disk for administrator recovery. Disk size, network configuration, credentials and guest OS availability must be reviewed; this is not in-place disk reinstall. The panel never destroys the old VM.

Console: same-origin HTTPS with HTTP Upgrade forwarding to /api/v1/vm-console; keep Proxmox private. The panel issues a short-lived one-use console nonce, rechecks the session cookie and ownership, and proxies binary traffic using server-side credentials. Verify this against your actual Proxmox version (VNC tickets differ by version). No host shell is exposed. VM history uses native Proxmox RRD samples. Docker history samples a bounded rotating batch of containers in the background, stores up to 30 days, and has no retroactive data.

## Discord MFA

Set DISCORD_MFA_BOT_TOKEN in the panel environment; use your own Discord bot, not a user token. The bot must be able to deliver direct messages. Users enroll with a recent Nimbus session and confirm a one-time DM code to prove access to the Discord account; enabling/disabling revokes existing sessions. Sign-in requires a primary Firebase/local credential plus the Discord DM code. Challenges expire after five minutes, have five attempts, and are single-use. No simulation mode. Discord DM delivery is not guaranteed; arrange an administrator-assisted account recovery procedure before enabling for production owners. The UI prompts for an OTP once after first-factor login. This is optional, not phishing-resistant MFA.

## External keys

Admin → API Keys: create an expiring scoped token, copy it once and store securely. Only the SHA-256 digest is stored. Tokens are limited to explicit /api/v1/external endpoints, cannot authenticate general panel routes, and are invalidated on key revocation or session-version change. Keys grant operator access across workloads for their selected scopes.
- GET /api/v1/external/services (services:read)
- POST /api/v1/external/services/:id/power/:action (services:power; start, stop, restart only)
- GET /api/v1/external/virtual-machines (virtual-machines:read)

Send x-nimbus-api-key in the HTTP header. Billing automation, provisioning endpoints, key CIDR policies, cross-cluster VM management and full firmware/disk hardware editing require further implementation. 

Before deploying: run all CI checks, then test with a disposable Proxmox template and actual Discord bot. Verify isolation across two separate users, replays, expired keys, concurrent provisioning, VNC session handling, rollback and recovery. CI without these providers cannot verify live provider behavior.

## Three VPS provisioning methods

Admin → Assign Service → VPS / Linux hosting:

1. **Nimbus Node — native KVM**: clone a locally approved, stopped, single standalone qcow2 Linux template, with hardware inherited from the template. Native clone remains in guest-setup state until an administrator confirms distinct credentials, identity and network configuration. Node power commands and status work for approved ready VMs; browser VNC, hardware edits, replacement, automatic public IP assignment, backup/expiry and VM deletion are not implemented for native KVM. Retain unresolved clone records and inspect the host; the agent never automatically removes a disk.
2. **Proxmox cluster — KVM**: approved online destination selection; existing clone, attach, console, resource history and replacement use the assigned node. Templates are on the original configured node. A task is tracked on the source node. Do not change the configured cluster or remove assigned node names.
3. **Nimbus Node — Linux container**: Ubuntu 22.04/24.04 container, using the existing Docker service model and resource limits. No privileged mode, kernel virtualization, automatic SSH/public IP or host shell. Its persistent user files are under /data. The container OS writable layer is not backed up by ordinary file backup. Disk hard enforcement requires the existing quota setup.

### Native KVM prerequisites

Use a dedicated virtualization-capable Linux compute node; do not mix native VM and Docker hosting on the same node. Before enabling, remove all existing Docker workloads, validate /dev/kvm and libvirt qemu:///system, install virsh, virt-clone and qemu-img, and create a dedicated root-owned VM storage directory with suitable libvirt service access (not writable by customers). Prepare sanitized stopped KVM domains with one standalone qcow2 disk, no passthrough/shared host filesystems, and only the default libvirt NAT network. Size the templates and maximum VM count so the sum of their RAM and CPU reservations fits the host with headroom. The agent checks available disk and requests nonsparse clone allocation. No automatic host repartitioning or KVM install is performed.

In the node agent's systemd environment:
```env
NIMBUS_KVM_ENABLED=true
NIMBUS_KVM_MAX_VMS=2
NIMBUS_KVM_VM_DIR=/var/lib/libvirt/images/nimbus
NIMBUS_KVM_TEMPLATES=ubuntu-24-04
```

On the panel in /opt/nimbus/.env:
```env
NIMBUS_KVM_NODE_IDS=YOUR_NIMBUS_NODE_OBJECT_ID
NIMBUS_KVM_NODE_CA_DIR=/etc/nimbus/kvm-node-ca
PROXMOX_ALLOWED_NODES=pve1,pve2
```

Set only the values you actually use. Install the node's verified TLS certificate or issuing CA at /etc/nimbus/kvm-node-ca/NODE_OBJECT_ID.pem on the panel. The agent certificate must match the enrolled agent URL via its SAN; use a trusted certificate issued for that address. Do not disable TLS verification. Ensure the panel service can read the trust files; never copy a private key. Restart the updated node agent and API. Native nodes are excluded from Docker placement and cannot be deleted/recycled while native VM records remain. The native clone request reserves a record and returns immediately. If the panel process restarts during a clone, the record may remain provisioning; a failed or interrupted clone requires operator reconciliation. Do not retry with a new ID without checking the node.

For the guest handover, use the node administrator's trusted console to set unique SSH keys/credentials and host identity, verify isolation and networking, shut the guest down, then click Confirm guest setup in Virtual Machines. No credentials are sent by the panel. Test on a disposable VM before using this with customers. No additional database is needed.
