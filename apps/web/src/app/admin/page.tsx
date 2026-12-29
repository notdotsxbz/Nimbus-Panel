"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { currentUser } from "@/lib/api";
import { GlassCard, Stat, StatusBadge } from "@/components/glass";

interface HealthData {database:string;uptimeSeconds:number;samples:number;clientErrors:number;serverErrors:number;p95Ms:number|null;p99Ms:number|null;sampleLimit:number;windowSeconds:number}
interface DashboardData {
  services: { customerCount: number; total: number; active: number; expired: number; suspended: number };
  nodes: { online: number; offline: number; ramTotalMb: number; ramAllocatedMb: number; diskTotalGb: number; diskAllocatedGb: number };
}

export default function AdminDashboard() {
  const [health,setHealth]=useState<HealthData|null>(null);
  const [healthFailed,setHealthFailed]=useState(false);
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const user = currentUser();
    if (!user) return;
    let alive = true;
    let running = false;
    const refresh = async () => {
      if (running || !alive) return;
      running = true;
      try {
        const [services, nodesRaw, capacity] = await Promise.all([
          api.get<DashboardData["services"]>("/services/stats"),
          api.get<{ items?: { connection?: { status: string }; ramTotalMb: number }[] } | { connection?: { status: string }; ramTotalMb: number }[]>("/nodes"),
          api.get<{ ramTotalMb: number; ramAllocatedMb: number; diskTotalGb: number; diskAllocatedGb: number }[]>("/nodes/capacity"),
        ]);
        // /nodes returns a plain array; tolerate both shapes defensively
        const nodeList = Array.isArray(nodesRaw) ? nodesRaw : nodesRaw.items ?? [];
        const online = nodeList.filter((n) => n.connection?.status === "online").length;
        if (!alive) return;
        setError(null);
        setData({
          services,
          nodes: {
            online,
            offline: nodeList.length - online,
            ramTotalMb: nodeList.reduce((s, n) => s + (n.ramTotalMb ?? 0), 0),
            ramAllocatedMb: capacity.reduce((sum, n) => sum + n.ramAllocatedMb, 0),
            diskTotalGb: capacity.reduce((sum, n) => sum + n.diskTotalGb, 0),
            diskAllocatedGb: capacity.reduce((sum, n) => sum + n.diskAllocatedGb, 0),
          },
        });
      } catch (err) {
        if (alive) setError(err instanceof Error ? err.message : "Failed to load dashboard");
      } finally { running = false; }
    };
    void refresh();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, 15000);
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => { alive = false; window.clearInterval(timer); window.removeEventListener("focus", onFocus); };
  }, []);

  useEffect(()=>{
    let alive=true,running=false;
    const refresh=async()=>{if(running||!alive)return;running=true;try{
      const value=await api.get<HealthData>("/operations/api-health");
      if(alive){setHealth(value);setHealthFailed(false);}
    }catch{if(alive)setHealthFailed(true);}finally{running=false;}};
    void refresh();const timer=window.setInterval(()=>{if(document.visibilityState==="visible")void refresh();},30000);
    return()=>{alive=false;window.clearInterval(timer);};
  },[]);
  if (error) {
    return (
      <GlassCard className="p-6 text-sm text-err" role="alert">
        {error}
      </GlassCard>
    );
  }

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold">Dashboard</h1>
        <p className="mt-1 text-sm text-muted">Live platform statistics — real data, no placeholders.</p>
      </header>

      <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-5">
        <Stat label="Customers" value={data?.services.customerCount ?? "—"} hint="Unique customers with a current service or ready VM" />
        <Stat label="Services" value={data?.services.total ?? "—"} />
        <Stat label="Active" value={data?.services.active ?? "—"} />
        <Stat label="Expired" value={data?.services.expired ?? "—"} />
        <Stat label="Suspended" value={data?.services.suspended ?? "—"} />
        <Stat label="Verified Online" value={data?.nodes.online ?? "—"} hint="Fresh heartbeat + authenticated agent" />
        <Stat label="Nodes Not Ready" value={data?.nodes.offline ?? "—"} hint="Offline, unreachable, enrolling or maintenance" />
        <Stat
          label="Total RAM"
          value={data ? `${(data.nodes.ramTotalMb / 1024).toFixed(1)} GB` : "—"}
          hint="Across all nodes"
        />
        <Stat label="Healthy node RAM assigned" value={data ? `${(data.nodes.ramAllocatedMb / 1024).toFixed(1)} GB` : "—"} />
        <Stat label="Healthy node disk assigned" value={data ? `${data.nodes.diskAllocatedGb} / ${data.nodes.diskTotalGb} GB` : "—"} />
      </div>

      <GlassCard className="p-6">
        <h2 className="mb-1 text-lg font-semibold">API health</h2>
        <p className="mb-4 text-xs text-muted">Rolling five-minute sample, up to 4,096 requests on this API process. Database driver connection state.</p>
        {healthFailed?<p role="alert" className="text-sm text-err">Health unavailable; retrying automatically.</p>:!health?<p className="text-sm text-muted">Loading health metrics…</p>:
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
          <Stat label="MongoDB" value={health.database} />
          <Stat label="Requests sampled" value={health.samples} />
          <Stat label="P95 latency" value={health.p95Ms===null?"—":health.p95Ms+" ms"} />
          <Stat label="P99 latency" value={health.p99Ms===null?"—":health.p99Ms+" ms"} />
          <Stat label="4xx responses" value={health.clientErrors} />
          <Stat label="5xx responses" value={health.serverErrors} />
        </div>}
      </GlassCard>
      <GlassCard className="p-6"><h2 className="font-semibold">Security alert centre</h2><p className="my-2 text-sm text-muted">Review failed authentication, credential changes and backup verification alerts.</p><a className="btn-ghost" href="/admin/security">View security events</a></GlassCard>
      <GlassCard className="p-6">
        <h2 className="mb-4 text-sm font-semibold uppercase tracking-wider text-muted">Quick actions</h2>
        <div className="flex flex-wrap gap-3">
          <a href="/admin/users" className="btn-primary">Add Customer</a>
          <a href="/admin/nodes" className="btn-ghost">Add Node</a>
          <a href="/admin/services" className="btn-ghost">Assign Service</a>
          <a href="/admin/domains" className="btn-ghost">Add Domain</a>
          <a href="/admin/network" className="btn-ghost">Allocate Port</a>
        </div>
      </GlassCard>
    </div>
  );
}
