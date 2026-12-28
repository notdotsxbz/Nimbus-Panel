# NIMBUS Hosting Panel

> **One Platform. Every Service. Every Device. Total Control.**

NIMBUS is a hosting control panel for Minecraft, Discord bots, websites, backends,
databases, Docker apps and more — with a clean, modern dashboard for **customers**
and a powerful admin panel for **you**.

📖 **Every command in detail:** [docs/COMMANDS.md](docs/COMMANDS.md)

---

## 🚀 Installation

Install NIMBUS on a **supported Ubuntu or Debian VPS** with the interactive installer.
The installer prepares the control plane, including Node.js, MongoDB, Redis, the API,
the Next.js web app, systemd services and nginx.

### 1. VPS requirements

| Requirement | Minimum / supported |
| --- | --- |
| Operating system | Ubuntu 20.04, 22.04, 24.04 or 26.04; Debian 11 or 12 |
| Architecture | amd64 (x86_64) or arm64 (aarch64) |
| RAM | 4 GB recommended minimum; 8 GB recommended when running workers |
| Free disk | At least 10 GB |
| Access | SSH account with sudo/root privileges |
| Network | Internet access; TCP 22, 80 and 443 for SSH and the panel |

The installer checks the OS/MongoDB compatibility matrix and stops on unsupported
OS/codename combinations. It selects the MongoDB series automatically; do not force
a different series unless you understand the compatibility risk.

Before installing:

- Create a DNS **A record** for your panel hostname pointing to the VPS public IPv4
  address (for example, `panel.example.com` → `YOUR_SERVER_IP`).
- If the DNS record is proxied through Cloudflare, temporarily set it to **DNS only**
  while requesting the initial Let's Encrypt certificate.
- Allow inbound **TCP 22, 80 and 443** in your cloud firewall/security group. Keep
  SSH restricted to your own IP where possible.
- Do not expose MongoDB (27017), Redis (6379), or the Docker API to the public internet.
- Compute nodes also need the service ports configured for the services you host
  (default TCP/UDP 4001–4050); see [docs/INSTALLATION.md](docs/INSTALLATION.md).

> **Existing VPS:** The installer is designed for NIMBUS and preserves an existing
> `/opt/nimbus/.env` and MongoDB data when re-run. It is not intended as a general
> installer on a server running unrelated applications. Review the script first.
> The installer updates the NIMBUS Git checkout to the selected repository branch.

### 2. Download and run the installer

Connect to the VPS over SSH, then run:

```bash
curl -fsSL https://raw.githubusercontent.com/notdotsxbz/Nimbus-Panel/main/installer/install.sh | sudo bash
```

To inspect the installer before running it:

```bash
curl -fsSL https://raw.githubusercontent.com/notdotsxbz/Nimbus-Panel/main/installer/install.sh -o nimbus-install.sh
less nimbus-install.sh
sudo bash nimbus-install.sh
```

The one-line command downloads a verified installer bundle and re-launches it with
your terminal attached so the interactive prompts work correctly.

### 3. Complete the setup wizard

| Prompt | What to enter |
| --- | --- |
| Panel domain or IP | Hostname or public IP used to open the panel |
| Hosting domain | Base domain used for customer subdomains |
| Administrator email | Owner/admin login email |
| Administrator password | Enter a unique password of at least 8 characters |
| SSL via Let's Encrypt now? | Answer `Y` only after DNS points to this VPS and TCP 80/443 are reachable |
| Proceed? | Review the installation plan and type `y` |

You can leave the administrator password blank only if you explicitly type
`CONFIRM` when asked. This accepts the temporary bootstrap password `admin`,
which the panel requires you to change at first login. **Use a unique password
instead whenever possible.**

Firebase, Cloudflare and Google Drive credentials are not needed during installation.
Configure optional integrations after signing in.

### 4. What the installer does

The current `installer/install.sh` workflow:

1. Checks the OS, architecture, available disk space and network connectivity.
2. Selects the MongoDB package series for the supported OS/codename and audits
   conflicting MongoDB APT repository entries.
3. Installs required base packages, Node.js 22+, MongoDB and Redis.
   An existing MongoDB installation is not automatically upgraded or downgraded.
4. Clones or updates the NIMBUS source in `/opt/nimbus`.
5. Creates `/opt/nimbus/.env` with generated secrets on a new installation.
   On a re-run, an existing `.env` is preserved.
6. Installs workspace dependencies and builds the API and web application.
7. Copies Next.js standalone static assets and public files into the runtime
   directory so the deployed UI can load its CSS and JavaScript.
8. Creates and enables the `nimbus-api` and `nimbus-web` systemd services.
9. Configures nginx and optionally requests a Let's Encrypt certificate.
10. Prints service status and the panel URL.

Full installation log: `/var/log/nimbus-install.log`.

### 5. Open the panel

When installation completes, open your configured URL, for example:

```text
https://panel.example.com
```

Sign in with the administrator email and password from the wizard. On a fresh
installation before Firebase is connected, the existing owner can use those
installer credentials for the initial sign-in. This limited local sign-in is
disabled automatically once both Firebase Admin and Firebase Web configuration
are connected. Then open **Admin → Settings** to finish Firebase setup. If you
used the temporary bootstrap password, change it immediately. If the panel does
not load or SSL issuance fails, check the service logs and the
[troubleshooting guide](docs/TROUBLESHOOTING.md).

### 6. Configure optional integrations

After signing in with an owner/admin account, open **Admin → Settings**. These
integrations are configured in the website; they are not part of the VPS installer.

- **Firebase Authentication:** create/select a Firebase project, enable the
  **Email/Password** provider, add your panel hostname to Firebase Authentication's
  authorized domains, and provide the Firebase Web App configuration plus the
  Firebase Admin service-account JSON in the Firebase settings. Treat the JSON
  private key as a secret; never commit it to GitHub or paste it into public chats.
  If Google Cloud blocks service-account key creation through an organization
  policy, the project administrator must review that policy, or use a project
  where key creation is permitted. Do not try to bypass an organization policy.
- **Cloudflare:** provide a narrowly scoped API token and the Zone ID for the
  domain NIMBUS should manage. Do **not** use your Global API Key.
- **Google Drive:** provide the Google OAuth Client ID and Client Secret, then
  complete the authorization flow. Add the exact redirect URI shown by NIMBUS
  to the OAuth client in Google Cloud Console.

For configuration details, see the
[Admin Guide](docs/ADMIN_GUIDE.md) and [Backup Guide](docs/BACKUP_GUIDE.md).

### 7. Add a compute node

Customer workloads run on compute nodes. In the panel, open **Admin → Nodes →
Add Node**, create the node and generate its enrollment token. On the compute
node itself, run the command shown by the panel. The general command format is:

```bash
curl -fsSL https://raw.githubusercontent.com/notdotsxbz/Nimbus-Panel/main/installer/install-node.sh | sudo bash -s -- \\
  --api https://panel.example.com \\
  --token YOUR_ENROLLMENT_TOKEN
```

Use the actual panel URL and token generated by NIMBUS. Treat the token as a
secret; the enrollment token is single-use and expires after 30 minutes.
The node installer supports Ubuntu and Debian, installs Docker and the NIMBUS
agent, and registers `nimbus-agent` as a systemd service. Check **Admin → Nodes**
to verify the node comes online.

### 8. Upgrade, back up and diagnose

**Upgrade an existing NIMBUS installation** (the upgrade script backs up the
MongoDB database and `.env` before updating code):

```bash
curl -fsSL https://raw.githubusercontent.com/notdotsxbz/Nimbus-Panel/main/installer/upgrade.sh | sudo bash
```

> **Important:** The automated upgrade script resets the checkout to `origin/main`
> and can discard local tracked-file changes. If you have modified the source, use
> the manual fast-forward procedure below instead. A control-plane backup does not
> include customer service volumes or Proxmox guest disks; back those up separately.

#### Manual update (existing VPS, preserve local source changes)

Only update from a reviewed, merged release on `main`. Test new provider integrations
on a staging VPS before enabling them in production. Connect to the control-plane VPS:

```bash
cd /opt/nimbus
sudo -u nimbus git status --short
sudo -u nimbus git branch --show-current
```

Continue only if the working tree is clean and the current branch is `main`.
If either check is not satisfied, stop and resolve the local changes first; do not
use a hard reset.

```bash
sudo bash /opt/nimbus/installer/backup.sh && \
cd /opt/nimbus && \
sudo -u nimbus git fetch origin --prune && \
sudo -u nimbus git merge --ff-only origin/main && \
sudo -u nimbus npm ci && \
sudo -u nimbus npm run build
```

When the build succeeds, restart and verify the existing services:

```bash
sudo systemctl restart nimbus-api nimbus-web
sleep 5
sudo systemctl is-active nimbus-api nimbus-web
git log -1 --oneline
sudo journalctl -u nimbus-api -n 30 --no-pager
sudo journalctl -u nimbus-web -n 30 --no-pager
```

Keep the existing `.env`, database and service data. A build or migration failure
must be diagnosed before restarting production services. If your installation uses
a custom build-time API origin, preserve that configuration when building the web app.
Update compute agents separately using the supported enrollment/update procedure
before provisioning workloads requiring new agent features.

**Run a diagnostic report:**

```bash
curl -fsSL https://raw.githubusercontent.com/notdotsxbz/Nimbus-Panel/main/installer/doctor.sh | sudo bash
```

**Run diagnostics and attempt safe service-restart repairs:**

```bash
curl -fsSL https://raw.githubusercontent.com/notdotsxbz/Nimbus-Panel/main/installer/doctor.sh | sudo bash -s -- --repair
```

**Create a control-plane backup:**

```bash
sudo bash /opt/nimbus/installer/backup.sh
```

**Useful service commands:**

```bash
sudo systemctl status nimbus-api nimbus-web mongod redis-server
sudo journalctl -u nimbus-api -n 100 --no-pager
sudo journalctl -u nimbus-web -n 100 --no-pager
```

See [docs/COMMANDS.md](docs/COMMANDS.md) for the complete command reference and
[docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) for common issues.
---

## 🎨 What's inside the panel

| Area | Highlights |
| --- | --- |
| **Customer dashboard** | Services at a glance, one-tap start/stop/restart, live console, file manager, backups, support tickets, dark/light themes |
| **Admin panel** | Users, roles, ban/delete, nodes (safe + owner force delete), services, allocations, domains, appearance studio, notifications, audit trail |
| **Security** | Login rate limiting, hashed passwords, session revocation on role change/ban, MongoDB user isolation, audit logs |

## Virtualization, monitoring and integration features

| Feature | Available functionality |
| --- | --- |
| Proxmox KVM VPS/VDS | Assign existing QEMU virtual machines or provision full clones of approved OS templates on one configured Proxmox node. |
| Graphical console | Browser-based noVNC console with short-lived, one-use connection tickets and server-side Proxmox authorization. |
| VM hardware and power | Start, gracefully shut down or reboot a VM; edit CPU cores and RAM while a VM is stopped. |
| OS replacement | Clone a fresh approved template to a new VM ID; preserve the old VM and its disk rather than wiping it. |
| Resource monitoring | Live status and resource usage, historical container samples (up to 30 days) and native Proxmox VM RRD graphs. No retroactive container metrics. |
| Domain allocations | Display a configured public hostname and port to users; supported new Java Minecraft installations lease available TCP allocations automatically. DNS records must be configured separately. |
| Discord 2FA | Optional DM-based one-time verification codes following primary authentication. |
| Scoped API keys | Expiring, revocable credentials with explicit read/power scopes for external integrations. Keys cannot authenticate general panel routes. |

### Optional provider setup

- **Proxmox:** as the panel owner, open **Admin → Virtual Machines → Proxmox
  node & OS templates**. Enter the HTTPS origin (e.g. `https://pve.example.com:8006`),
  node name, API token (`user@realm!tokenid=secret`), and the Proxmox CA certificate
  if necessary. Nimbus verifies access and stores credentials encrypted. Create
  QEMU OS templates on Proxmox first, refresh the discovered templates in Nimbus,
  select approved templates, then save. Deploy an approved template or assign an
  existing VM to a customer. Customers use **Dashboard → Virtual Machines**.
  One node is supported; the address/node identity is fixed once configured to
  prevent existing VM IDs being redirected to another host. Token rotation and
  template approval remain available. Existing environment settings
  (`PROXMOX_URL`, `PROXMOX_NODE`, `PROXMOX_API_TOKEN`, `PROXMOX_TEMPLATE_IDS`,
  `PROXMOX_CA_PEM`) remain a fallback. Use a private trusted host and least-privilege token.
- **noVNC:** ensure the reverse proxy forwards WebSocket upgrades for
  `/api/v1/vm-console`. Use same-origin HTTPS; validate the actual Proxmox console
  ticket flow before making it available to customers.
- **Discord MFA:** open **Admin → Settings → Discord two-factor authentication**
  as the owner. Enter the Discord bot token and validate/save; only non-secret bot
  status is returned. Use the same bot identity for subsequent token rotation.
  The existing `DISCORD_MFA_BOT_TOKEN` environment variable remains a fallback.
  Users enroll from account settings. Verify the bot can deliver DMs before
  enrollment. Establish an administrator recovery process before production use;
  DM-based MFA is not phishing-resistant.
- **External integrations:** open **Admin → API Keys** after completing account
  setup. Select the minimum necessary scope, copy the secret once and keep it
  private. The header is `x-nimbus-api-key`; revoke unused credentials.
  Current scopes are `services:read`, `services:power` and
  `virtual-machines:read`.

No provider credentials are required for ordinary Docker hosting. Do not commit
tokens, private keys or `.env` files to Git.

**Deployment limitations:** Automated builds and integration checks do not verify
a live Proxmox host or Discord bot. Validate provider credentials, ownership
isolation, console connections, template/network configuration and recovery on a
staging environment first. Multi-node VM management, LXC, cloning existing customer
VMs, full disk/network/firmware editing and payment/provisioning automation are
not included in this implementation.

Read the [Virtualization and Security Guide](docs/VIRTUALIZATION_AND_SECURITY.md)
for configuration, permissions, endpoints and limitations, and the
[Domain Guide](docs/DOMAIN_GUIDE.md) for Minecraft DNS/port setup.

## 🧑‍💻 For developers

```bash
git clone https://github.com/notdotsxbz/Nimbus-Panel.git
cd Nimbus-Panel
npm install
cp .env.example .env    # fill in real values; JWT_SECRET: openssl rand -hex 48
npm run dev:api         # API  → http://localhost:4000
npm run dev:web         # UI   → http://localhost:3000
```

Requirements: **Node.js ≥ 22**, MongoDB ≥ 6, Redis ≥ 6.
Tests: `bash installer/tests/syntax-check.sh` (and the other suites in
`installer/tests/`) · all guides in the [docs/](docs/) folder.

## 📚 Documentation

[Installation](docs/INSTALLATION.md) · [Commands](docs/COMMANDS.md) ·
[Admin Guide](docs/ADMIN_GUIDE.md) · [User Guide](docs/USER_GUIDE.md) ·
[Node Guide](docs/NODE_GUIDE.md) · [Domains](docs/DOMAIN_GUIDE.md) ·
[Minecraft](docs/MINECRAFT_GUIDE.md) · [Backups](docs/BACKUP_GUIDE.md) ·
[Mobile/PWA](docs/MOBILE_GUIDE.md) · [API](docs/API_GUIDE.md) ·
[Security](docs/SECURITY.md) · [Virtualization and Security](docs/VIRTUALIZATION_AND_SECURITY.md) · [Troubleshooting](docs/TROUBLESHOOTING.md)

## License

`SPDX-License-Identifier: Apache-2.0`

**License:** Apache License 2.0
Copyright 2026 Shahbaz.

This project is licensed under the Apache License, Version 2.0. You may obtain a
copy of the License at: [https://www.apache.org/licenses/LICENSE-2.0](https://www.apache.org/licenses/LICENSE-2.0)

The complete license text is in the [LICENSE](LICENSE) file at the repository root.



### Service deletion and capacity reconciliation

Update the control plane **and every compute node agent** to the same release
(using the existing node upgrade procedure). Delete from **Admin → Services**;
the agent removes only matching service/rollback containers and verifies
absence, preserving service data directories. If the node is unreachable the
record remains pending deletion. The durable deletion queue retries up to three
times, reports the reason on the Services page, and resumes after API restarts.
Click Retry deletion once the underlying issue is resolved. A previously pending
legacy record needs a new click to opt into the queue. The agent confirms absence
before allocations and the database record are removed. Owner-attested orphan
recovery is available for offline/retired or missing nodes after verifying
container absence independently. Allocations are released only after verified
deletion or explicit owner recovery.

Failed installs reserve capacity until the updated agent confirms no service
container exists. On insufficient capacity, the API checks a bounded batch of
older failed records; retries also verify absence and recheck RAM/disk limits.
The data directory remains on disk, so monitor host filesystem usage separately.



### AWS and private-network agent connectivity

A fresh node heartbeat proves only agent-to-panel traffic. Installing, starting and deleting services also require the panel to reach the authenticated agent on TCP 7443. For instances in a routable private network, allow inbound TCP 7443 in the compute instance security group from the panel instance's security group (when supported) or its private IPv4 /32. If a host firewall is active, allow the same source there. Do not expose the management port to the entire internet.

In Admin → Nodes → Details → Edit, keep the public allocation IPv4 unchanged and enter the compute node's private IPv4 in **Private agent IP**. Save, then use **Test agent connection** in Details. Existing nodes use their original public route until configured. Clearing the private field restores that public route. This does not change enrollment credentials, server data or customer allocations. Retry service deletion after the authenticated test succeeds. Unreachable agents cannot confirm removal; Nimbus retains the service record and allocation instead of falsely reporting success.


**Node readiness:** Admin Nodes and the admin dashboard distinguish incoming heartbeats from authenticated panel-to-agent commands. A node is **Verified online** only with a heartbeat within 60 seconds and a successful current agent capability probe; failed probes show **Command connection failed**, and stale heartbeats show **Heartbeat offline**. The page refreshes automatically and shows the management endpoint and last check. Only verified, non-maintenance nodes are offered in the service assignment capacity list. These checks measure management availability, not public Minecraft port accessibility. The underlying `online` database field remains the heartbeat flag for compatibility.


### Background service installation

The Admin service wizard submits catalog installations with `backgroundInstall: true` and receives an installing record without waiting for Docker or application health verification. The persisted installation queue runs on the control plane; the panel automatically refreshes while installation or retry is pending. Initial catalog operation history is recorded when verification finishes. Older API clients can omit the flag to keep their synchronous response. An interrupted claimed job is marked failed after its bounded lease; Nimbus never blindly repeats Docker installation without confirming container absence. Inspect Installation details in All Services for the actual failure, and use Retry installation only after the cause is corrected.

Minecraft first-start and replacement containers may take up to **15 minutes** to become healthy after Docker launches them, allowing time for downloads, Paper remapping, and world generation on fractional CPUs. Other images retain their four-minute budget. The control-plane request and installation queue lease are longer than the readiness phase. Health, exact version, container identity, and running-state verification still apply. Failed startups retain diagnostics; increasing the time budget does not guarantee startup on inadequate resources.

### Minecraft customer software and plugins

New Minecraft service assignments default to Vanilla when it is enabled. Customers
can switch between enabled built-in Vanilla, Paper, Purpur, Spigot, Folia, Fabric
and Quilt adapters without an administrator manually publishing each game version.
In the Software tab, choose a software and a listed version or type the exact game
version and select **Back up & change software/version**. Nimbus checks official
metadata, Java runtime availability and the selected software before starting the
existing backup and verified replacement workflow. Disabled versions and software
remain blocked. Forge/NeoForge catalog entries and arbitrary custom JARs are not
automatically installable with these adapters. Additional administrator-configured
software continues to use the existing customer-access and publication controls.

The Plugins tab offers **Download & install**, which automatically prefers the
newest compatible stable Modrinth release (beta/alpha only when no stable release
is available), using the service's recorded Minecraft version and plugin loader.
**Choose version** remains available to select a compatible release manually.
The API checks project, loader, game version, download source, size and checksum
before writing to the service's plugins folder. Restart the Minecraft server to
load the plugin. Vanilla and mod-only loaders do not have a Bukkit plugin folder
installation workflow; dependencies are not installed automatically.

### Daily service plans and retirement

The service assignment wizard accepts 1–3650 days, each exactly 24 hours. Leave duration blank for an unlimited plan. The API calculates
the deadline from server time. In All Services, **+31 days** adds 31 days to
the current deadline (or from today for a legacy expired plan). Renewal
does not change a suspended workload's power state. Plan edits and renewal
are blocked once deletion is queued.

Finite Docker services with active or suspended subscriptions enter the durable
verified deletion queue when their deadline passes. The worker checks once per
minute and waits for in-flight lifecycle operations. It removes the container
and service record, releasing allocations only after authenticated confirmation
of container absence. Transient node failures retry automatically with a
bounded delay. As with normal deletion, service files are retained on the
compute host for administrator recovery, not available through the customer's
deleted service. Download backups to a separate device before expiry.
Previously expired records that were already marked expired under the old
suspension policy are not automatically removed; review them individually.
Existing active or suspended finite plans are subject to automatic deletion,
including overdue plans at deployment. Review deadlines before deploying.

### Set up public Java Minecraft allocations

1. In Admin → Nodes, verify the compute node is online and its public IP is
   current. The private agent address is only for authenticated panel traffic.
2. In Admin → Allocations, select the compute node, its public IP, an unused
   port (for example 4001), and TCP. Click Allocate. Repeat for each server.
3. In the compute node's cloud firewall/security group, permit inbound TCP
   on only the allocated game ports from the intended players. Keep TCP 7443
   restricted to the panel's private source; do not expose SSH or databases.
4. Configure a public DNS hostname such as play.example.com and enter it
   in the allocation. Minecraft customers only see the hostname and port;
   without a hostname the panel shows a configuration warning, not the IP.
   A direct DNS-only record exposes the origin IP. For origin shielding,
   use a compatible DDoS-protected Minecraft/TCP proxy and restrict origin
   game-port access to the proxy as documented by its provider.
5. Assign a new supported Java Minecraft service on the same node. Nimbus
   automatically leases an unused TCP allocation and publishes it to the
   container. The customer uses hostname:port in Minecraft Java Multiplayer.
   A verified container mapping is not proof of public DNS or firewall access.
   Allocation creation alone does not reconfigure already installed containers.

### Paper and Folia installation version compatibility

Nimbus resolves the exact game version and official PaperMC build artifact before
provisioning, a software change, or an installation retry. It prefers stable
builds for that game version; if none are available it can select an available
prerelease build of the same version. For Paper/Folia the resolved content-addressed
official download URL is passed to the container installer, avoiding old helper
version-parser failures such as `Invalid value for minecraft version: 26.3-rc-3`.
Existing failed installations can be retried without deleting their service
record or changing their plan. The official Java runtime, health and exact
startup version checks still apply. This workflow replaces competing custom
Paper/Folia download overrides with the verified official artifact.

### Minecraft reinstall

Minecraft reinstall now queues a verified container recreation, preserving the existing data directory, service ID, allocation and expiry. Update both the panel and compute agent before using it. Download a backup first. The agent refuses to discard an unresolved upgrade recovery container. Previously wiped data cannot be recovered by reinstall.


### Verify the public IPv4 independently of the node agent connection

The node status now requires a fresh authenticated heartbeat, a successful
management-endpoint check, and a match between the configured public IPv4
and the agent observation. The agent refreshes this observation approximately
once per minute using EC2 IMDSv2 where available, otherwise a fixed HTTPS
IPv4 egress lookup (checkip.amazonaws.com). An egress IP can differ from a
public ingress address behind NAT; such a mismatch requires administrator
review, and the panel does not claim the node is verified. Older agents and
failed lookups show an unverified address instead of green online status.
New Minecraft provisioning and the capacity selector require a verified node.
Existing service management remains available over the authenticated private
agent endpoint. This does not open ports, modify DNS, or verify a game port
from the public Internet; separately verify allocations and firewall rules.
Update both the panel and all compute agents.


### Live service status
The agent (1.1.0+) sends a bounded Docker container inventory in each authenticated heartbeat, separate from the service's saved lifecycle state. A stale heartbeat (over 60 seconds), retired node, or missing node is displayed as **Node offline**. Older agents and failed Docker checks show **Status unverified**. A successful empty inventory indicates a stopped or absent container. Minecraft shows **Healthy on node** only when Docker confirms health and the node's public IPv4 observation matches its configured address. This is not a public Minecraft connection test. The admin and customer lists refresh automatically; no service records or files are deleted because a node disconnects. Upgrade both panel and node agent after deployment.


### Custom Minecraft addresses (one per service)

1. Own a domain or delegated DNS zone, e.g. `play.cyou`, and manage it in Cloudflare.
2. In **Admin → Settings → Minecraft custom addresses**, enter that suffix, its Cloudflare Zone ID and a scoped token with zone read + DNS read/write permissions. This is independent of the panel website's Cloudflare integration. Changes are staged to preserve existing addresses; token rotation is supported.
3. Configure an ordinary TCP allocation with a valid DNS-only hostname resolving to the compute node's current public IPv4. Do not use the website hostname.
4. Customers open their Minecraft service's Overview → Change server address and choose a name such as `oakmc`. Nimbus automatically creates DNS-only CNAME and Minecraft SRV records pointing to the default allocation hostname and leased port.
5. New services receive one managed address automatically using a stable eight-character alphanumeric label without a fixed prefix; an explicit custom name is preserved. Customers can remove the address and choose another. Existing legacy addresses are preserved until removed. The database unique indexes enforce the limit under simultaneous requests. The normal allocation remains unchanged. Minecraft Java can use `oakmc.play.cyou` with no explicit port when SRV is available; `oakmc.play.cyou:4001` is an example fallback.
6. DNS records are removed only if marked as owned by that specific alias; orphaned aliases are cleaned in the background after service deletion, reassignment or allocation changes. If DNS removal fails, the slot remains reserved until cleanup succeeds. Service deletion waits for verified managed DNS cleanup before releasing allocations. Direct-origin domain aliases do not hide the origin IP from DNS lookups and are not DDoS protection.

A DNS record being created does not guarantee propagation or public game reachability.

### Live panel operations

- **Admin → Settings → Website maintenance:** blocks customer/staff sign-ins and authenticated panel API requests; owners and administrators retain access. Existing game containers continue running. The toggle is persisted in MongoDB.
- **Admin → Activity:** paginated, automatically refreshed audit events (action, actor, target and timestamp; diagnostic details are not exposed).
- Customer/admin tickets, service lists and overview, backups, domains, allocations and notifications refresh in place. Server uptime is measured from the Docker container's actual start time; upgrade the compute node agent to obtain this metric.
- The Minecraft Software tab discovers available game versions from official provider metadata, including PaperMC, Purpur, Fabric, Forge and NeoForge. Installation still confirms the specific game version, available runtime and loader compatibility. Unsupported historical/pre-release loader coordinates are not guessed. Software switching retains the pre-upgrade backup requirement.


### Panel protection and Minecraft optimization

- The API rejects excessive in-flight and aggregate requests before parsing request bodies, in addition to existing authenticated endpoint throttles. Fresh NGINX installations also limit API requests/connections per connecting IP. These are application-layer safeguards, **not** protection against bandwidth saturation or direct Minecraft TCP/UDP floods. For public game servers use upstream game-aware filtering/proxying and restrict origin access; Cloudflare DNS-only records do not hide the origin.
- Existing installations use the API protection automatically after updating. To apply the optional NGINX limits, add the two zone declarations shown in `installer/install.sh` to `/etc/nginx/conf.d/nimbus-request-limits.conf`, add the four limit directives to the existing API location, then validate with `sudo nginx -t` and reload. If behind a CDN, configure trusted real-IP ranges first to avoid grouping legitimate visitors. Set `NIMBUS_TRUST_LOCAL_PROXY=true` in the API environment **only** after the local reverse proxy overwrites `X-Forwarded-For` with a trusted client address, and restrict direct access to API port 4000.
- Login and registration support Cloudflare Turnstile. Create a managed widget for the exact panel hostname in [Cloudflare Turnstile](https://developers.cloudflare.com/turnstile/get-started/). Open Admin → Settings → CAPTCHA protection as the panel owner, enter the site and secret keys, enable the checkbox, complete Test CAPTCHA and select Verify & enable. Settings take effect without a restart; the secret is encrypted in MongoDB and is never returned to the browser. Existing `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` environment variables remain the fallback until settings are saved. An explicit saved disable overrides that fallback. With no configured keys, existing authentication remains available; incomplete enabled configuration fails closed. For emergency recovery by the VPS operator, set `TURNSTILE_EMERGENCY_DISABLE=true` in the API environment and restart `nimbus-api`; save CAPTCHA as disabled in Settings, remove the flag, restart again, then test and enable corrected keys. Never commit keys. Nimbus verifies tokens at the session endpoints (including Google and local owner bootstrap login); Firebase's own public authentication endpoints remain subject to Firebase's own protections. Test login and registration in a fresh browser session before closing your administrator session.
- Minecraft Overview → Optimize server requires the service to be stopped and confirmed by its agent. It backs up `server.properties` in the service directory and reduces view/simulation distance based on assigned RAM, preserving smaller existing values and other settings. Start the service again to apply. It does not remove plugins/worlds, change JVM allocation, or guarantee lag-free performance. To undo, restore the saved properties file while stopped.
- The Minecraft software tab uses official version discovery (plus exact version verification); publication approval remains available for other catalog entries and intentionally disabled/incompatible versions remain blocked.




### EC2 dynamic public IP synchronization (no Elastic IP required)

On EC2, normal stop/start can change the public IPv4. Keep the compute agent on a
reachable private IPv4 (TCP 7443 restricted to the panel) and use the latest agent
with authenticated IMDSv2 public IPv4 observations. In Admin → Nodes → Edit, enable
**Automatically synchronize EC2 public IP**. This works before a port pool exists.
Fresh observations are reconciled every minute; NAT/HTTPS egress is never used to
change the address. Managed Minecraft pools update their own Cloudflare A records
and allocations, including assigned ports, without changing the customer's alias.
Manually configured allocation hostnames, load balancers and DNS records are not
rewritten; migrate to managed pools through the allocation replacement workflow.
The private command address is never changed.

The main panel's domain must recover before agents can reach its HTTPS API. On
the EC2 **panel** host, after updating Nimbus, run:

```bash
sudo python3 /opt/nimbus/installer/panel-dns-sync.py install
```

Use your existing panel hostname, its Cloudflare Zone ID (not account ID), and
a separate narrowly scoped DNS Read/Edit token for that zone. The setup prompts
for the token without echoing it, verifies exactly one existing A record, shows the
record and EC2 IP, then asks for confirmation. It pins that record's ID; no records
are created or deleted. The root-only configuration is stored in
`/etc/nimbus/panel-dns-sync.json`. Do not copy it into Git or share it.
The standalone systemd timer starts on boot and runs every minute independently
of the API/database, using IMDSv2 only and preserving DNS proxy status/TTL.
The panel hostname must already have a single A record and an appropriate
public network route. Allow DNS propagation; never claim uptime while EC2 is stopped.

```bash
sudo systemctl status nimbus-panel-dns-sync.timer --no-pager
sudo journalctl -u nimbus-panel-dns-sync.service -n 30 --no-pager
sudo systemctl start nimbus-panel-dns-sync.service
```

To disable automatic panel DNS synchronization, run
`sudo systemctl disable --now nimbus-panel-dns-sync.timer` and revoke the scoped
token when no longer needed. To change credentials or the selected record,
rerun installation and confirm the new configuration. DNS caching can delay
connections after IP changes; normal EC2 public IPv4 and compute usage still
have AWS charges.

### Automated Minecraft allocations
Configure the Minecraft DNS zone and scoped token under Admin → Settings, then
open Admin → Allocations → Automated Minecraft port pool. Select a verified
IPv4 node and a TCP range (for example 4001–4050). Nimbus creates a DNS-only
node hostname using a short stable label (`n-` plus ten hexadecimal characters)
and new free port records without replacing existing allocations. Existing long
node hostnames remain valid and continue to reconcile.
For a manual allocation, enter a hostname under a configured suffix and leave
**Create and maintain DNS automatically** enabled. The node must report a fresh
matching public IPv4, and Nimbus confirms the owned DNS-only A record before
saving the allocation. An existing unowned record is never overwritten; choose
another name, or verify and manage that existing record yourself with the option
off. Use different hostnames for different direct compute nodes. DNS management
does not publish Docker ports or open firewalls; verify the actual game address
and assigned port before reporting it reachable.
New Java Minecraft installations lease an available port automatically.
Cloud firewall and host firewall rules must still permit the chosen ports.
Nimbus periodically reconciles its own DNS record, following verified configured
IP changes; opted-in AWS nodes using a private agent endpoint can also follow
authenticated IMDSv2 public IPv4 observations. NAT egress observations do not
automatically replace a configured address. Existing manually managed allocations
are not modified. If a historical database contains duplicate node/port/protocol
records, resolve the duplicate leases safely before creating a new pool.
Customers can use existing custom aliases (one per service for new aliases), or point their own
domain's DNS-only CNAME and Java SRV at the displayed node hostname and port.
DNS-only records are not volumetric DDoS protection; configure a compatible
game proxy or provider-level filtering separately.
The plugin catalog also supports server-side mods for Fabric, Forge, NeoForge
and Quilt, verifying the exact selected Minecraft version and artifact checksum.
GeyserMC and Floodgate official downloads are linked separately; Bedrock
connectivity requires a separately published UDP allocation.


#### Changing Minecraft DNS settings
In Admin → Settings → Minecraft custom addresses, enter the new suffix, zone
ID and token. Validate credentials to test DNS read/write access using a unique
temporary TXT record, then save. Changing the active suffix is a staged
migration: all new customer aliases use the new suffix, while existing aliases
and managed allocation hostnames keep their original domain and credentials.
No live addresses are renamed or deleted automatically. Customers can remove their old alias and create a new alias on the new suffix, subject to one managed address per service. Existing port pools continue to reconcile their original DNS
records. Keep the old domain active and use the previous-zone token rotation
control before its token expires. Changing zone IDs for the same suffix is
blocked while managed resources exist, as old allocation rows lack zone IDs.
Reset is allowed only when no custom alias records or managed allocation
records remain. It disables the current configuration without deleting Cloudflare
records; encrypted previous configurations remain available for recovery.


#### Minecraft management and allocation updates
- In Admin → Allocations, select a previously validated DNS suffix for managed
  bulk allocation pools. Select unused allocations to delete up to 500 at once;
  assigned and reserved ports and any live DNS alias references are protected.
- Players shows online Java players and RCON entity data when the selected
  Minecraft software supports the standard commands. Public head previews use
  mc-heads.net; unavailable values are explicitly marked.
- Worlds allows seed editing and archiving recognized Java world folders while
  the service is confirmed stopped. Regeneration archives the original folders
  rather than destroying them. Download a backup first; don't power on during
  an archive operation. Import a world folder into a separate staging directory,
  then rename it manually while stopped; no ZIP extraction.
- Plugins and Mods have separate Modrinth views with loader/version checks.
- Properties has a formatted MOTD preview and 64×64 PNG icon upload. Managed
  Minecraft installations can use the packaged Nimbus icon when PANEL_DOMAIN
  is configured; existing icons are not intentionally overwritten.
- Customer-owned virtual machines appear under My Services. Admin VM management
  and the existing VM management route remain available.

DNS-only Minecraft records still resolve to the origin unless a game ingress is configured. An optional AWS TCP NLB deployment is described below.

#### Minecraft subdomain deletion
Removing a custom Minecraft address deletes its Nimbus-marked Cloudflare CNAME
and Minecraft SRV records in their original configured zone and verifies their
absence before freeing the address. If Cloudflare cannot confirm removal, the
reservation remains and cleanup retries automatically. Server deletion also
waits for managed aliases to be cleared before releasing its allocations.
Shared node hostnames and unrelated or manually maintained DNS records are not
deleted. Existing orphaned reservations are handled by the periodic cleanup
sweep; records without a matching Nimbus reservation require manual review.

### Minecraft service access and optional game edge
New Minecraft services request one managed subdomain automatically after installation and allocation, given valid DNS settings. Admins can choose the label when assigning a service; legacy aliases remain until removed. Owners can grant/revoke existing customer access per service in the Users tab. Overview is implicit, and file/console/plugin/backup access can expose or modify server data. For optional AWS TCP ingress, see [AWS Minecraft edge deployment](docs/aws-minecraft-edge.md); it requires real AWS infrastructure and origin firewall isolation, not just a panel toggle.


## Built-in smart search (no additional service)

Nimbus defaults to dependency-free, server-side local smart search. It ranks exact, prefix and substring matches, supports adjacent-character typos and short edit distances, case/accent normalization and multi-word matches. It works in admin users, services, software, navigation and compatible Modrinth plugin/mod results, including Discord. No API key, external search process, additional database or persistent search index is needed. For small databases, leave `ELASTICSEARCH_URL` and `ELASTICSEARCH_API_KEY` empty; no migration is required. Fuzzy ranking is bounded to 5,000 authorized candidates and a fixed per-query edit-distance work budget; larger user collections use the existing paginated database search. All results are drawn from the current authorized candidate list. Modrinth remains the plugin catalog; an upstream miss can look at up to 100 popular compatible projects, not the entire catalog.

## Optional Elasticsearch search

Nimbus can use Elasticsearch 8+ REST APIs for relevance, prefix/substring matches
and fuzzy matching in the admin user, service and software searches, navigation
palette, and the Modrinth plugin/mod results (including the Discord bridge).
MongoDB and Modrinth remain the sources of truth. This is an on-demand, bounded
secondary search cache, not a full catalog mirror or a replacement for database
pagination.

1. Provision a private Elasticsearch cluster with a trusted TLS certificate.
   In production, an HTTPS URL and an encoded Elasticsearch API key are required.
   Keep port 9200 private; never expose the cluster to browsers or commit credentials.
2. Give the key only permissions for the dedicated index below: create_index,
   read, write, delete, and maintenance operations needed for refresh and cleanup.
   Use an isolated index per Nimbus deployment.
3. Add these to the API environment (for installer deployments, `/opt/nimbus/.env`):

   ```dotenv
   ELASTICSEARCH_URL=https://your-private-elasticsearch:9200
   ELASTICSEARCH_API_KEY=your-encoded-api-key
   ELASTICSEARCH_INDEX=nimbus-search-v1
   ```

4. Restart the API (`sudo systemctl restart nimbus-api`) or recreate the Docker
   Compose API container. The index is created lazily during the first search.
   If the cluster is unavailable, misconfigured, or disabled, the built-in local smart search
   remains available; no account or installation operation depends on it.

Elasticsearch receives only the selected searchable fields of currently authorized
records (including usernames and email addresses for staff user searches). Treat
the index as private personal data; do not connect an untrusted cluster. Credentials,
OTP values, full user records, service secrets, and installed artifacts are never
indexed. Stale snapshots cannot be returned and are pruned after one day on a
best-effort basis; configure cluster-level retention and delete the dedicated index
when disabling the integration permanently. MongoDB still rechecks active users
before returning them. The bounded user cache supports up to 5,000 active accounts
per search; larger installations fall back to database search. Existing service
list limits and category/version filters remain in place.

Modrinth still controls catalog coverage, compatibility and pagination; Elasticsearch
or the built-in local search reranks the compatible result page returned by Modrinth. When a panel search
gets no matches upstream, Nimbus also searches up to 100 popular compatible
projects for typo matches. This is not a full Modrinth mirror. Installation still validates versions
and checksums exactly as before.
