# Nimbus Under Attack Mode — deployment and verification

This feature adds application-level challenge enforcement, not a replacement for
network-level DDoS mitigation. Cloudflare's edge rule is scoped to the panel's
configured WEB_URL hostname and browser HTML navigations; the origin enforces
verification for API requests, page navigation, and VM console access. Existing
authenticated node enrollment/heartbeat, scoped external API key endpoints,
and explicitly supported Discord bridge requests remain usable and rate limited.
Discord bridge requests must present their configured bearer secret and Discord
identity; normal link, ownership, permission and recent MFA checks still apply. No Minecraft gameplay ports are modified.

## Configure before activation

1. In Cloudflare DNS, ensure the panel hostname is proxied (orange cloud), with
   Full (strict) TLS and a valid origin certificate. Do not proxy Minecraft
   gameplay with the ordinary HTTP proxy.
2. Set up a production Turnstile widget for the actual panel hostname. In Nimbus
   Admin > Settings > CAPTCHA, save and validate the site key and secret, and
   enable it. Never use Cloudflare test keys in production.
3. Connect the panel's Cloudflare zone in Admin > Settings > Cloudflare (not
   Minecraft DNS). Use a zone-scoped API token with Zone Read, DNS Read and Config Settings
   Write (configuration rules). Preserve any other permissions needed for
   existing integrations. See https://developers.cloudflare.com/rules/configuration-rules/settings/
   and https://developers.cloudflare.com/ruleset-engine/rulesets-api/update-rule/.
4. Do not cache panel HTML, RSC responses or API responses at the edge; keep a
   cache bypass rule for the panel hostname if you customized Cloudflare caching.
   Leave static immutable Next assets cacheable if desired.
5. Protect the origin itself: in AWS restrict public panel HTTP/HTTPS ingress to
   Cloudflare's published IP ranges (include IPv6 if enabled), keeping SSH and
   agent access restricted to authorized sources. Do not change the game node
   port rules. Use https://www.cloudflare.com/ips/ and keep the allowlist current.
   Configure NGINX real-IP handling with only Cloudflare's trusted ranges and
   `real_ip_header CF-Connecting-IP;` so per-client rate limits use visitor IPs.
   Never blindly trust a header from arbitrary direct clients. The existing
   NGINX API proxy must continue overwriting X-Forwarded-For with the resolved
   remote_addr, and keep the internal API and Next ports closed to public access.
6. Next uses NIMBUS_INTERNAL_API_URL (default http://127.0.0.1:4000); set it in the
   web service environment only if the API listens elsewhere.

## Run the acceptance checks

- Keep an owner/admin session and Cloudflare dashboard available. Enable Under
  Attack Mode in Admin > Settings > DDoS protection. The DB change takes effect
  on subsequent requests, with the Cloudflare rule update confirmed separately.
- A fresh private browser window must show the Cloudflare edge check (depending
  on prior edge clearance) and Nimbus verification before seeing panel pages.
- Without clearance, requests to the panel API must return 403 with
  UNDER_ATTACK (or be blocked by Cloudflare earlier).
- Complete Turnstile once; navigation and API requests should work for two hours
  or until the mode is disabled/re-enabled. Login/registration CAPTCHA remains
  independent, as do account authentication and authorization.
- Verify a node heartbeat still works and test an authorized external API key.
- Disable protection; a fresh browser should access the normal login page.
  Existing unrelated Cloudflare rules and baseline rate limits are untouched.
- Inspect the Activity log for platform.protection.* entries.

If edge synchronization fails, Nimbus reports edge error and retains origin
protection. Rotate the token for the same Cloudflare zone and retry the toggle.
Do not disconnect or change zones while protection is active. Cloudflare edge
propagation is managed by Cloudflare; the panel cannot guarantee instantaneous
global propagation. If the Turnstile service becomes unavailable, verification
fails closed. For emergency recovery, the infrastructure owner must separately
disable the Nimbus-owned Cloudflare rule in Cloudflare and reset the
under-attack platform setting from the trusted database console; do not expose an
unauthenticated emergency endpoint. Record the emergency operation in the
operator's incident log.

The rate limiter is bounded and process-local; a multi-replica API deployment
requires shared rate-limit state and coordinated settings writes. Large
volumetric network attacks must be handled by the upstream provider; application
middleware alone cannot protect saturated network links.
