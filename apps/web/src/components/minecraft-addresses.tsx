"use client";

import { confirmDeletion } from "@/components/action-confirmation";
import { FormEvent, useEffect, useState } from "react";
import { api } from "@/lib/api";
import { CopyField } from "@/components/glass";

interface AddressRow { id: string; hostname: string; port: number; serviceId: string; state: string }
interface AddressData { configured: boolean; domain: string | null; limit: number; used: number; items: AddressRow[]; primaryId: string | null; pending?:boolean; error?:string|null }
type Props = { serviceId: string; defaultAddress: string | null; };

export function MinecraftAddresses({ serviceId, defaultAddress }: Props) {
  const [data, setData] = useState<AddressData | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const endpoint = "/services/" + serviceId + "/minecraft-addresses";

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    setData(null);
    const refresh = async () => {
      try {
        const next = await api.get<AddressData>(endpoint);
        if (alive) setData(next);
      } catch { if (alive) setData(null); }
      if (alive) timer = setTimeout(refresh, 15000);
    };
    void refresh();
    return () => { alive = false; clearTimeout(timer); };
  }, [endpoint]);

  const primary = data?.items.find(a => a.id === data.primaryId && a.serviceId === serviceId && a.state === "active");
  const replace = data?.used === 1 ? data.items.find(a => a.serviceId === serviceId && a.state === "active") : undefined;
  const limitBlocked = !!data && data.used >= data.limit && !replace;
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); if (!name.trim() || busy) return;
    if (replace && !window.confirm("Change your current address? The old address will stop working. Your server and port stay unchanged. DNS may take a few minutes.")) return;
    setBusy(true); setError(null);
    try { setData(await api.post<AddressData>(endpoint, { name: name.trim(), ...(replace ? { replaceId: replace.id } : {}) })); setName(""); }
    catch (err) { setError(err instanceof Error ? err.message : "Could not change address"); try { setData(await api.get<AddressData>(endpoint)); } catch {} }
    finally { setBusy(false); }
  };
  const select = async (id: string | null) => {
    setBusy(true); setError(null);
    try { setData(await api.patch<AddressData>(endpoint + "/primary", { aliasId: id })); }
    catch (err) { setError(err instanceof Error ? err.message : "Could not change address"); }
    finally { setBusy(false); }
  };
  const remove = async (id: string) => {
    if (!await confirmDeletion("Remove this custom Minecraft address and its managed Cloudflare CNAME and SRV records? The default address and server files are unchanged.")) return;
    setBusy(true); setError(null);
    try { setData(await api.del<AddressData>(endpoint + "/" + id)); }
    catch (err) { setError(err instanceof Error ? err.message : "Could not remove address"); try { setData(await api.get<AddressData>(endpoint)); } catch {} }
    finally { setBusy(false); }
  };

  return <div className="space-y-3">
    {primary ? <CopyField label="Server address" value={primary.hostname} /> :
      defaultAddress ? <CopyField label="Server address" value={defaultAddress} /> : null}
    {data?.pending && <p className="text-xs text-amber-300">Automatic address pending: {data.error || "waiting for DNS and installation verification"}</p>}
    <button type="button" className="btn-ghost text-sm" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>Change server address</button>
    {expanded && <div className="glass-soft space-y-3 rounded-xl p-4">
      <p className="text-xs text-muted">Choose one Minecraft address. Changing it replaces the existing name without changing your server or game port. DNS changes may take a few minutes.</p>
      {!data ? <p className="text-sm text-muted">Checking custom address availability…</p> : !data.configured ? <p className="text-sm text-amber-300">Your administrator has not configured custom Minecraft DNS yet.</p> : <>
        <form className="space-y-2" onSubmit={submit}>
          <label className="label" htmlFor="minecraft-alias-name">Choose your custom address</label>
          <div className="flex flex-wrap items-center gap-2">
            <input id="minecraft-alias-name" required pattern="[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?" maxLength={63} className="input min-w-32 flex-1" placeholder="your-server" value={name} onChange={e => setName(e.target.value)} disabled={busy || limitBlocked} />
            <span className="font-mono text-sm">.{data.domain}</span>
            <button className="btn-primary" disabled={busy || limitBlocked || !name.trim() || !defaultAddress}>{replace ? "Change address" : "Create address"}</button>
          </div>
          {!defaultAddress && <p className="text-xs text-amber-300">Ask your administrator to configure a default game hostname first.</p>}
          {limitBlocked && <p className="text-xs text-amber-300">Wait for DNS cleanup or remove legacy addresses before changing the name.</p>}
        </form>
      </>}
      {data?.items.map(row => <div key={row.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-3">
        <div className="min-w-0 break-all">
          <p className="font-mono text-sm">{row.hostname}</p>
          <p className="text-xs text-muted">{row.serviceId !== serviceId ? "Another server · " : ""}{row.state === "active" ? row.id === data.primaryId ? "Primary address" : "DNS created" : row.state === "inactive" ? "Service inactive" : "DNS cleanup pending (automatic retry)"}</p>
        </div>
        <div className="flex gap-2">
          {row.state === "active" && row.serviceId === serviceId && data.primaryId !== row.id && <button className="btn-ghost text-xs" disabled={busy} onClick={() => void select(row.id)}>Use address</button>}
          <button className="btn-danger text-xs" disabled={busy} onClick={() => void remove(row.id)}>Remove subdomain</button>
        </div>
      </div>)}
      {primary && defaultAddress && <button className="btn-ghost text-xs" disabled={busy} onClick={() => void select(null)}>Use allocation address</button>}
      {defaultAddress && <details className="rounded-lg border border-white/10 p-3 text-sm">
        <summary className="cursor-pointer">Use your own domain</summary>
        <p className="mt-2 text-xs text-muted">If you own a domain, create a DNS-only CNAME for your chosen subdomain pointing to the default game hostname, and use the same port. Alternatively add a Minecraft Java SRV record with the default hostname as target and the allocated port. Manage those records at your domain provider; Nimbus does not claim or modify domains outside the configured hosting zone.</p>
        <CopyField label="Default endpoint" value={defaultAddress}/>
      </details>}
      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
    </div>}
  </div>;
}

