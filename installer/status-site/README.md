# Dedicated public status site

The QubixHost status page is served at `https://status.qubixhost.cyou/` (the exact requested hostname).

1. Add an A record for `status` in the `qubixhost.cyou` DNS zone, pointing at the panel VPS public IPv4. Remove a conflicting record only if you own it. Initially use DNS-only while issuing the origin TLS certificate.
2. Deploy the merged Nimbus release using your existing update workflow.
3. Run `sudo bash /opt/nimbus/installer/enable-status-site.sh`.
4. Once DNS resolves, run `sudo certbot --nginx -d status.qubixhost.cyou --redirect`. If Certbot is not installed, install the Ubuntu packages `certbot` and `python3-certbot-nginx` first.
5. If using Cloudflare proxy, enable it after confirming HTTPS and keep Full (strict) TLS mode. Test the exact host and its API.

The installer creates a separate Nginx vhost and copies the static HTML, CSS, JavaScript and Nimbus N icon to `/var/www/nimbus-public-status`. It does not modify the existing panel vhost, and leaves the certificate setup to Certbot. Rerun the installer after status asset updates; it preserves existing managed TLS configuration.

The status host has no login, dashboard, admin, or file routes. The only proxied API is `GET /api/v1/operations/status`, with credentials removed and explicit rate and timeout limits. A narrowly scoped anonymous status read also remains available when panel Under Attack Mode is enabled (normal rate limits remain).

The status hostname is currently fixed in the installer and the panel's status link. For another domain, adapt both the vhost installer and the panel link before issuing a certificate.

The site uses the panel's default appearance and background, displays the configured node names, and shows agent uptime in hours. Use public-safe node names; do not include credentials or private infrastructure details. Agent uptime is not necessarily host or container uptime. Recent heartbeat observations provide the uptime percentage (up to 30 days), not a guarantee of historical availability. The page refreshes its status every 30 seconds.

The existing panel `/status` route remains a fallback. The public status site shares the same VPS and API, so it cannot independently measure a total VPS outage. If the API fails, the static page shows unknown status rather than asserting all game servers are offline.

Verify:
```sh
curl -I https://status.qubixhost.cyou/
curl -sS https://status.qubixhost.cyou/api/v1/operations/status
curl -I https://status.qubixhost.cyou/login # 404 expected
```

Expected: HTTP 200 for the page and the JSON endpoint, HTTP 404 for the login path. For the appearance payload, check the HTTP status without printing embedded media:

```bash
curl -sS -o /dev/null -w '%{http_code}\n' 'https://status.qubixhost.cyou/api/v1/operations/status?view=appearance'
```

## Troubleshooting

If the API returns JSON but the home page returns HTTP 500, check the static site installation and Nginx logs on the control-plane VPS:

```bash
sudo bash /opt/nimbus/installer/enable-status-site.sh
sudo nginx -t
sudo ls -lh /var/www/nimbus-public-status/
sudo namei -l /var/www/nimbus-public-status/index.html
sudo tail -n 50 /var/log/nginx/error.log
sudo systemctl status nimbus-api nimbus-web nginx --no-pager
curl -i http://127.0.0.1:4000/api/v1/operations/status
```

For stale branding after updating, rerun the status installer and hard-refresh the browser. Review logs locally and redact credentials before sharing. Do not disable panel security checks or expose the API port publicly to fix this site.
