# Domain Guide

## Default Nimbus domain

Set `HOSTING_DOMAIN` during install (e.g. `nimbushost.com`). Every service then gets
a free hostname automatically:

| Service | Hostname |
| --- | --- |
| Minecraft | `play-username.nimbushost.com` |
| Website | `username.nimbushost.com` |
| Backend | `api-username.nimbushost.com` |
| Discord HTTP | `bot-username.nimbushost.com` |

DNS setup on the hosting zone:

- **Websites/backends/bots:** wildcard `A` record `*.nimbushost.com → node IP`, reverse
  proxy routes by Host header, automatic SSL.
- **Minecraft:** per-service `A` record, or an `SRV` record
  `_minecraft._tcp.play-username → 5 0 PORT play-username.nimbushost.com`.

Database hostnames stay private by default.

## Customer custom domains

1. Customer adds the domain in **My Domains**.
2. NIMBUS issues a TXT verification token (`_nimbus.<domain>`).
3. Customer creates the TXT record and presses **Verify** — takeover and duplicates
   are impossible because a claimed domain cannot be re-claimed.
4. Verified domains are mapped to services (A / AAAA / CNAME / SRV as appropriate).
5. SSL is issued and renewed automatically for HTTP traffic.

## Cloudflare integration

Configure a **scoped** API token (Zone → DNS → Edit for the hosting zone only):

```env
CLOUDFLARE_API_TOKEN=...
CLOUDFLARE_ZONE_ID=...
```

NIMBUS then creates/removes records via API. Account passwords are never requested,
and a global API key must never be used.

## Important

HTTPS certificates secure websites and HTTP APIs — they do **not** encrypt raw
TCP/UDP game traffic (Minecraft, most bots). For Minecraft, SRV routing plus the
server's own protocol is the correct path.


## Java Minecraft allocation aliases

1. Create a DNS-only A (IPv4) or AAAA (IPv6) record for a hostname such as
   `play.example.com`, pointing to the compute node's public address. Do not
   use an ordinary HTTP CDN proxy for native Minecraft traffic.
2. In Admin → Allocations, select the node, enter the public address and a free
   TCP port, and enter the hostname in **Public domain**. The IP is kept for
   administration; the customer receives the hostname and port. Use **Domain**
   to change or remove an alias on an existing allocation without restarting.
3. Update the compute agent before installing. New supported Java Minecraft
   installations automatically claim an unused TCP allocation on the selected
   node, publish that host port to container TCP 25565, and retain the lease on
   failure so it can be retried. Normal software upgrades retain port bindings.
4. Allow the assigned TCP port in the node firewall and cloud security group.
   The customer can copy `play.example.com:4001` from Overview / Network.
   Optional: configure the Java Minecraft SRV record manually to enable
   connecting without typing the port.

DNS creation and propagation are not performed by this allocation alias field.
The DNS name does not hide the public IP from DNS queries and is not a proxy.
Existing running containers are not recreated automatically; old unbound
services need a separately planned migration. A service with no free pool port
is installed without a published port. Do not expose database or control-plane
ports to the public Internet.
