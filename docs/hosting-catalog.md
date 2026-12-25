# Hosting catalog expansion

The existing MongoDB catalog, version records, sync jobs, audit history and
customer provisioning operations are retained. On API startup, new presets
are inserted by unique identifier; existing settings are not overwritten.
New entries start with customer visibility, automatic synchronization and
automatic publishing disabled. No running server is upgraded by a sync.

## Admin setup

1. Back up Nimbus and deploy the API and web builds from the merged branch.
2. Open Admin → Software. Search or filter by category; select a software entry.
3. Check its official website/source, repository, Docker image reference and
   installation configuration. Click Fetch versions, inspect the preview,
   import the appropriate versions or run the existing manual sync action.
4. After a successful sync, select a schedule (24h for runtime/container feeds,
   6h for OS release metadata). Scheduled sync uses durable retry jobs. Manual
   source entries have no automatic feed.
5. Approve an appropriate version and choose a recommended/default version.
   Check actual Docker architecture, digest and image startup behavior in a
   disposable service before making the entry available to customers.
6. Docker tag installers require an exact upstream repository/tag, a manifest
   digest and a matching Linux CPU architecture. Resync old Docker metadata
   before attempting a new install. Digest pinning is not the same as verifying
   publisher signatures or scanning images for vulnerabilities.
7. Startup command accepts JSON argv (for example ["node","index.js"]); it is
   applied for new provisioning only. Existing services retain their own
   startup command on upgrades. No arbitrary installation script is executed.
8. For VPS, use the separate virtualization-provider workflow and approved
   bootable templates. OS entries are release metadata; no Docker image is
   treated as a VPS disk image.

## Added catalog entries

- Runtimes: Bun (upstream GitHub releases), Ruby and Rust (Docker tags).
- Databases: Valkey (upstream Docker tags), SQLite (upstream GitHub tags).
- Operating systems: Ubuntu (Ubuntu LTS feed), Debian, Rocky Linux and Alpine (official release-page metadata adapters), AlmaLinux,
  Fedora (official release page, manual metadata management).
- Web: Nginx, Apache HTTP Server, Caddy, WordPress, Node.js, Static HTML
  (Docker tags); OpenLiteSpeed, Laravel (upstream tags), PHP-FPM (PHP feed).
- Discord: Node.js and Python bot runtimes (Docker tags), Discord.js,
  Discord.py, Eris and JDA (upstream tags), custom Docker (manual).
- Backend: Node.js, Python, Go (Docker tags), Express, NestJS, Django, Flask,
  FastAPI, Spring Boot, Laravel and Rails (upstream tags), ASP.NET Core
  (Microsoft .NET feed).
- VPS hosting entry (manual metadata; separate provider).
- Existing Minecraft, Lavalink, .NET, custom Docker, Debian 12, Ubuntu 24.04,
  Go, Java, MariaDB and other entries remain intact.

## Sources and limitations

The source protocols are documented at:
- https://docs.docker.com/reference/api/hub/latest/operations/ListRepositoryTags/
- https://docs.docker.com/docker-hub/image-library/trusted-content/
- https://docs.github.com/en/rest/repos/repos#list-repository-tags
- https://changelogs.ubuntu.com/meta-release-lts
- https://openrouter.ai/collections/free-models

Exact upstream websites and repository IDs are stored in the catalog presets.
A successful local parser/unit test does not verify a live upstream response.
Live source verification, end-to-end customer provisioning, and hypervisor
image testing must be performed before enabling the new entries for customers.
Framework tags are release metadata, not container tags. Database-specific
credential generation and volume layout, application-specific installation
scripts, and OS image downloads/security auditing require separate reviewed
adapters. Official feeds may return bounded recent histories rather than
every historical release. No automatic OS patching or upgrades are performed.

## Discord and assistant

In Admin → Settings configure both the Discord MFA bot and OAuth2 application
credentials. Register the exact redirect URL displayed by Nimbus in the
Discord OAuth2 application; then sign in again and use Account Settings →
Connect Discord account. The button is shown even when configuration is
incomplete, with an explanation. Do not distribute bot tokens or OAuth secrets.

Ask Nimbus retains the zero-price OpenRouter policy and privacy constraints.
A blank response now triggers one bounded retry with a larger output budget.
Only visible answer content is returned. Provider outages and free-tier
availability may still prevent a response; no paid model is substituted.
