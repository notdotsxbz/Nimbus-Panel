// Modify only the Nimbus-owned rule; never overwrite another ruleset's rules.
export class CloudflareProtectionError extends Error {}
type Credentials = { token: string; zoneId: string };
type Rule = { id: string; ref?: string; enabled?: boolean };
type Ruleset = { id: string; rules?: Rule[] };
export async function syncCloudflareProtection(credentials: Credentials, hostname: string, enabled: boolean, request = fetch) {
  if (!/^[a-z0-9.-]+$/.test(hostname)) throw new CloudflareProtectionError("Invalid panel hostname");
  const base = "https://api.cloudflare.com/client/v4/zones/" + encodeURIComponent(credentials.zoneId);
  async function call<T>(path: string, method = "GET", body?: unknown, missing = false): Promise<T | null> {
    const res = await request(base + path, { method, headers: { authorization: "Bearer " + credentials.token, "content-type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(10000), redirect: "error" });
    if (missing && res.status === 404) return null;
    const data = await res.json() as {success?: boolean; result?: T};
    if (!res.ok || !data.success || !data.result) throw new CloudflareProtectionError("Cloudflare configuration rule request failed (HTTP " + res.status + ")");
    return data.result;
  }
  if (enabled) {
    const zone = await call<{name:string}>("");
    if (!zone?.name || (hostname !== zone.name && !hostname.endsWith("." + zone.name))) throw new CloudflareProtectionError("Panel hostname is not in the connected Cloudflare zone");
    const records = await call<Array<{name:string;proxied?:boolean;type:string}>>("/dns_records?name=" + encodeURIComponent(hostname));
    if (!records?.some(r => r.name === hostname && r.proxied === true && ["A","AAAA","CNAME"].includes(r.type))) throw new CloudflareProtectionError("Panel hostname must have a proxied Cloudflare DNS record");
  }
  const ref = "nimbus_under_attack";
  const rule = { ref, description: "Nimbus panel Under Attack Mode", enabled, action: "set_config",
    expression: '(http.host eq "' + hostname + '" and http.request.method in {"GET" "HEAD"} and not starts_with(http.request.uri.path, "/api/") and any(http.request.headers["accept"][*] contains "text/html"))',
    action_parameters: {security_level: "under_attack"} };
  const phase = "/rulesets/phases/http_config_settings/entrypoint";
  const existing = await call<Ruleset>(phase, "GET", undefined, true);
  let result: Ruleset | null;
  if (!existing) {
    if (!enabled) return;
    result = await call<Ruleset>("/rulesets", "POST", {name:"Nimbus configuration rules",kind:"zone",phase:"http_config_settings",rules:[rule]});
  } else {
    const owned = existing.rules?.find(r => r.ref === ref);
    if (!owned && !enabled) return;
    result = await call<Ruleset>("/rulesets/" + existing.id + "/rules" + (owned ? "/" + owned.id : ""), owned ? "PATCH" : "POST", rule);
  }
  if (!result?.rules?.some(r => r.ref === ref && r.enabled === enabled)) throw new CloudflareProtectionError("Cloudflare did not confirm the requested rule state");
}
