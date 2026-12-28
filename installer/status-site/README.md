# Dedicated public status site

The QubixHost status page is served at `https://staues.qubixhost.cyou/` (the exact requested hostname).

1. Add an A record for `staues` in the `qubixhost.cyou` DNS zone, pointing at the panel VPS public IPv4. Remove a conflicting record only if you own it. Initially use DNS-only while issuing the origin TLS certificate.
2. Deploy the merged Nimbus release using your existing update workflow.
3. Run `sudo bash /opt/nimbus/installer/enable-status-site.sh`.
4. Once DNS resolves, run `sudo certbot --nginx -d staues.qubixhost.cyou --redirect`. If Certbot is not installed, install the Ubuntu packages `certbot` and `python3-certbot-nginx` first.
5. If using Cloudflare proxy, enable it after confirming HTTPS and keep Full (strict) TLS mode. Test the exact host and its API.

The installer creates a separate Nginx vhost and copies the three static assets to `/var/www/nimbus-public-status`. It does not modify the existing panel vhost, and leaves the certificate setup to Certbot. Rerun the installer after status asset updates; it preserves existing managed TLS configuration.

The status host has no login, dashboard, admin, or file routes. The only proxied API is `GET /api/v1/operations/status`, with credentials removed and explicit rate and timeout limits. A narrowly scoped anonymous status read also remains available when panel Under Attack Mode is enabled (normal rate limits remain).

The existing panel `/status` route remains a fallback. The public status site shares the same VPS and API, so it cannot independently measure a total VPS outage. If the API fails, the static page shows unknown status rather than asserting all game servers are offline.

Verify:
```sh
curl -I https://staues.qubixhost.cyou/
curl -sS https://staues.qubixhost.cyou/api/v1/operations/status
curl -I https://staues.qubixhost.cyou/login # 404 expected
```
