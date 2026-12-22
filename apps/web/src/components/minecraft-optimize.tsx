"use client";
import { useState } from "react";
import { GlassCard } from "@/components/glass";
import { api } from "@/lib/api";

export function MinecraftOptimize({ serviceId, stopped }: { serviceId: string; stopped: boolean }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function optimize() {
    if (!stopped || busy || !window.confirm("Apply conservative view and simulation distances? A copy of server.properties will be saved. Start the server again afterwards.")) return;
    setBusy(true); setMessage("");
    try {
      const result = await api.post<{ changes: Record<string, number>; backup: string | null }>(`/services/${serviceId}/optimize`);
      setMessage(result.backup ? "Saved: " + Object.entries(result.changes).map(([k,v])=>k+"="+v).join(", ") + ". Original: " + result.backup + ". Start the server to apply." : "Existing settings are already at or below the recommended distances.");
    } catch (e) { setMessage(e instanceof Error ? e.message : "Could not optimize."); }
    finally { setBusy(false); }
  }
  return <GlassCard className="p-5"><div className="flex flex-wrap items-center justify-between gap-3"><div className="max-w-xl"><h2 className="font-semibold">Server optimization</h2><p className="mt-1 text-sm text-muted">Reduce chunk rendering and simulation workload using your RAM plan. No worlds or plugins are removed. This may reduce lag, but cannot guarantee performance.</p></div><button className="btn-primary" disabled={busy||!stopped} onClick={()=>void optimize()}>{busy?"Optimizing…":"Optimize server"}</button></div>{!stopped&&<p className="mt-2 text-xs text-amber-300">Stop the server and wait for confirmation to optimize safely.</p>}{message&&<p role="status" className="mt-3 text-sm">{message}</p>}</GlassCard>;
}
