# NIMBUS production-readiness plan

This document maps the supplied production-readiness checklist to the repository's actual stack and separates existing controls from work that requires additional infrastructure. Do not enable Redis, OpenTelemetry, or a database migration until the corresponding service, credentials and deployment path exist.

## Current architecture

- Web: Next.js 16, React 19, TypeScript and Tailwind CSS in apps/web.
- API: NestJS 12, Node.js 22+, Mongoose 9 and MongoDB in apps/api.
- Compute: Go node agent in apps/node-agent, reached through authenticated API calls.
- Shared contracts: packages/shared.
- CI: GitHub Actions builds web/API/agent, runs shared/API/agent regression tests, npm audit and a secret scan.

## Controls already present

- Global JWT and role guards, explicit role annotations, global Nest throttling and request flood protection.
- Global validation pipe with whitelist, transformation and rejection of non-whitelisted fields.
- Production security headers, credentialed CORS restricted to the configured web origin, and HTTPS enforcement for external node/bot connections.
- Sensitive integration values are encrypted before storage; admin endpoints are role-restricted.
- Auth challenges are stored as hashes, expire, are consumed once and have bounded attempts. The Discord bridge checks account linking, token version, customer role, service ownership and recent MFA for mutations.
- Customer server backups verify archive checksums and restore through the node-agent staged restore flow. These are workload backups, not MongoDB point-in-time recovery.
- Web API requests include a request ID and explicit timeout. Node-agent calls use explicit timeouts and reject redirects.
- CI runs web/API builds, shared tests, agent tests, customer service regression tests, a MongoDB-backed API smoke test, dependency audit and secret scanning.

## Included with this integration

- Software catalog version reads are batched by software ID instead of issuing one version query per catalog item. This removes an existing N+1 query pattern in SoftwareService.customerOptions.
- Discord bridge service names are resolved only against the linked customer's own service list, then passed through normal Nimbus ownership and permission checks.
- OTP presentation uses the existing server-side challenge APIs; the domino animation cannot validate a code locally.

## Remaining work: infrastructure or wider product changes required

### Performance and data access

- [ ] Add Redis only after a Redis endpoint, persistence policy, TLS/authentication, memory limit and outage behavior are defined. Start with shared rate-limit state and measured hot reads. Never cache secrets or authorization decisions without a scoped invalidation model.
- [ ] Audit high-volume customer list/search endpoints for cursor pagination and stable sort keys. Existing fixed limits are safer than unbounded queries, but are not a complete cursor-pagination strategy.
- [ ] Add debounce and request cancellation to each search box that currently fires per keystroke.
- [ ] Use Next image optimization/WebP and lazy loading for non-critical images; reserve dimensions for media containers.
- [ ] Configure Brotli/gzip at the reverse proxy/CDN. Avoid compressing the same response both in proxy and API.

### Security

- [ ] Plan Argon2id as a versioned password-hash migration. Keep verification for existing bcrypt hashes during migration, re-hash on successful login, and remove legacy verification only after adoption is measured. Do not bulk-reset or reinterpret existing hashes.
- [ ] Review authentication cookie scope, HttpOnly, Secure, SameSite, expiry and rotation against actual deployment domains. The frontend also uses a browser-side session token; removing it requires a coordinated auth-client migration and compatibility tests.
- [ ] Keep every privileged route behind existing global guards and add per-service permission tests for new routes.
- [ ] Use a shared Redis-backed rate limiter before horizontal API scaling; process-local throttles are not a cluster-wide limiter.

### Reliability and observability

- [ ] Define MongoDB replica-set/managed-cluster topology, encrypted off-host backups, restore drills and PITR retention. Customer workload archives are not control-plane database backups.
- [ ] Add structured JSON logs with a validated correlation ID carried from reverse proxy through web/API to node-agent. Never log OTPs, tokens, secret-bearing bodies or uploaded contents.
- [ ] Add OpenTelemetry traces and metrics only when an OTLP collector/backend is deployed and retention/access controls are set.
- [ ] Add circuit breakers/backoff only around idempotent upstream calls; keep destructive operations fail-closed and avoid blind retries.
- [ ] Set P95/P99 latency and error-rate SLOs, then connect alerting to an external metrics backend.
- [ ] Add progressive rollout/rollback to the deployment system and document the tested rollback command. CI success alone is not proof of safe production rollback.

## Release checklist

- [ ] npm run build and npm run typecheck pass on the release commit.
- [ ] npm run test and the MongoDB-backed API smoke/regression suites pass.
- [ ] npm audit --audit-level=low and repository secret scan pass.
- [ ] Verify OTP success, wrong code, expiry, attempt exhaustion, cancellation and reduced-motion behavior for both 6- and 8-digit challenges.
- [ ] Verify Discord link/unlink, account lookup, each exposed command, service-name matching (including spaces), duplicate-name rejection, delegated permissions, cross-customer denial and fresh-MFA requirements.
- [ ] Restore a recent MongoDB backup in a non-production environment and verify a customer workload backup/restore separately.
- [ ] Confirm reverse-proxy compression, TLS, request-size limits, trusted-proxy configuration and monitoring alerts in the target deployment.

## Operational decisions before adding infrastructure

Do not turn on Redis, tracing exporters, new cache layers or a password-hash migration by code change alone. These require provisioned services, secrets, dashboards, retention and an operator-tested failure/rollback plan. Add application hooks together with that deployment work.