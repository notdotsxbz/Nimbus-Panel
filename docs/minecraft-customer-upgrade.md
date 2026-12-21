# Minecraft customer management upgrade

Scope: the Minecraft customer workflow requested for this release. The larger hosting-platform checklist is an ongoing roadmap, not a certification that every provider operation works. No existing database collections or user accounts are removed.

## Existing vs new feature inventory

| Area | Previous implementation | This release | Remaining dependencies |
|---|---|---|---|
| Admin users, nodes, allocations, lifecycle and audit | Existing routes and UI | Preserved | Live EC2/Docker integration tests |
| Minecraft provisioning and verified ports | Existing allocation lease, runtime resolver, install queue | Vanilla preselected; exact official version validation in both customer and admin flows; persist successful upgrade metadata | Active node, published/allowed adapter, official metadata |
| Customer service navigation | Existing service-specific dashboard | Preserved; regression tests updated | Signed-in smoke test |
| Metrics and connection | Existing authenticated Docker telemetry and published address | Live CPU/RAM/disk bars and session graphs; separate verified IP and port | Node telemetry and valid public allocation |
| File manager | Existing text editor and text-only upload | Expanded editor, binary upload to 100 MiB, bounded atomic agent write and symlink refusal | Updated agent and reverse proxy |
| Console | Existing polled logs and command proxy | Minecraft RCON client, error propagation and command output | Running itzg server with RCON; live command test |
| Backup | Existing local and Drive records and staged restores | Local downloadable backup flow, per-service ownership checks and streamed TAR download | Updated agent, disk space, same-origin authenticated cookie; stop service for a consistent world snapshot |
| Software | Existing catalog and published versions | Owner bulk opt-in for supported enabled built-ins; exact version verification; existing disabled versions respected | Forge/NeoForge and other unsupported adapters not automatically enabled; software changes still require supported runtime and successful health checks |
| Plugins | Existing folder shortcut | Modrinth search, versions, binary JAR install and SHA-512 verification; optional encrypted owner token | Modrinth/CDN access; exact compatible loader/version; restart to activate. Dependency installation and automatic updates are not included |
| Cloudflare/domain management | Existing connector, TXT verification, domain records and allocation aliases | Preserved | Automatic per-customer DNS provisioning, DNS ownership hardening and live A/AAAA/SRV testing are separate work; do not infer DNS verification from a database entry |
| Proxmox/VPS | Existing provider setup, template clone, hardware, power, VNC and history routes | Preserved | Real Proxmox infrastructure, SSH and VNC verification; no claim of full VPS file/backup automation |
| Other hosting types | Existing catalog, generic files and console | Preserved; binary upload available to authorized service owners | Real workload tests |
| Authentication, API keys, notification and activity | Existing Firebase/local auth, Discord MFA, scoped API keys, notification/audit modules | Preserved | Dedicated integration tests and billing/checkout integration not part of this release |

## Deploy
Back up the panel database, merge the PR, build and restart the panel. For existing stock nginx installations run `sudo bash installer/enable-large-uploads.sh`; it backs up the site config and rolls back if nginx validation/reload fails. Update every compute node using the existing agent upgrade script. If using a different proxy or upstream CDN, configure its 100 MiB request limit separately. Existing JSON requests stay small; the binary route is streamed.

Owner: Admin → Settings → Minecraft software choices → Enable official choices. This explicitly permits customer on-demand validation for the supported built-in adapters; the normal catalog controls still apply. Modrinth uses its public read API by default. An optional owner-supplied token is encrypted, never sent to the browser or CDN.

## Tests
Local web typecheck, production web build and API build; navigation and backend ownership/Modrinth validation tests; Go binary and symlink regression tests are wired into existing agent CI. Run live smoke tests on an expendable Minecraft service before broad deployment. No live EC2, Cloudflare, Modrinth installation, Proxmox or customer credential tests were performed locally. Local noVNC dependency resolution warning is unrelated to this change.
