"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { api } from "@/lib/api";
import { GlassCard, StatusBadge, EmptyState } from "@/components/glass";

interface ServiceRow {
  _id: string;
  name: string;
  type: string;
  status: string;
  runtimeStatus?: string;
}

export default function MyServices() {
  const [services, setServices] = useState<ServiceRow[] | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [vms,setVms]=useState<{_id:string;vmid:number;name:string;state:string}[]>([]);
  const [vmError,setVmError]=useState("");
  const load = useCallback(async () => {
    setError(null);
    void api.get<{_id:string;vmid:number;name:string;state:string}[]>("/virtual-machines").then(rows=>{setVms(rows.filter(v=>Number.isInteger(v.vmid)));setVmError("");}).catch(()=>setVmError("Virtual machine list unavailable."));
    try {
      const res = await api.get<{ items?: ServiceRow[] } | ServiceRow[]>("/services");
      setServices(Array.isArray(res) ? res : res.items ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load your services.");
    }
  }, []);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      if (!document.hidden) await load();
      if (alive) timer = setTimeout(refresh, 10000);
    };
    void refresh();
    return () => { alive = false; clearTimeout(timer); };
  }, [load]);

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold">My Services</h1><Link href="/dashboard/recycle-bin" className="btn-ghost">Recycle bin</Link>
        <p className="mt-1 text-sm text-muted">Everything assigned to your account.</p>
      </header>
      {error ? (
        <GlassCard className="space-y-3 p-6">
          <p role="alert" className="text-sm text-red-300">{error}</p>
          <button className="btn-ghost" onClick={() => void load()}>Retry</button>
        </GlassCard>
      ) : services === null ? (
        <GlassCard className="p-10 text-center text-sm text-muted">Loading…</GlassCard>
      ) : services.length === 0 && vms.length === 0 ? (
        <EmptyState title="No services yet" hint="Your assigned services will show up here." />
      ) : (
        <div className="space-y-3">
          {services.map((s) => (
            <Link key={s._id} href={`/dashboard/services/${s._id}`} aria-label={`Manage ${s.name}`} className="glass flex items-center justify-between gap-4 px-5 py-4 transition-colors hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white">
              <div className="flex items-center gap-4">
                <span className={`status-dot status-${s.runtimeStatus ?? (s.status === "online" ? "unverified" : s.status)}`} aria-hidden />
                <div>
                  <p className="font-medium">{s.name}</p>
                  <p className="text-xs uppercase tracking-wider text-muted">{s.type}</p>
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-3">
                <StatusBadge status={s.runtimeStatus ?? (s.status === "online" ? "unverified" : s.status)} />
                <span className="btn-primary shrink-0 !px-4 !py-2 text-sm">Manage <span aria-hidden>→</span></span>
              </div>
            </Link>
          ))}
        </div>
      )}
      {vmError&&<p className="text-sm text-muted">{vmError}</p>}
      {vms.map(vm=><Link key={vm._id} href={`/dashboard/virtual-machines?vm=${encodeURIComponent(vm._id)}`} className="glass flex items-center justify-between gap-4 px-5 py-4 hover:bg-white/10"><div><p className="font-medium">{vm.name}</p><p className="text-xs text-muted">Virtual machine · #{vm.vmid} · {vm.state}</p></div><span className="btn-primary !px-4 !py-2 text-sm">Manage →</span></Link>)}
    </div>
  );
}

