"use client";
import { useState } from "react";
import { GlassCard } from "@/components/glass";
import { api } from "@/lib/api";

export function MinecraftOptimize({ serviceId, stopped }: { serviceId: string; stopped: boolean }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [players, setPlayers] = useState("10");
  const [sampling, setSampling] = useState(false);
  const validPlayers = Number.isInteger(Number(players)) && Number(players) >= 1 && Number(players) <= 10000;
  async function samplePlayers() {
    setSampling(true); setMessage("");
    try {
      const result = await api.get<{online:number}>(`/services/${serviceId}/players`);
      if (!Number.isInteger(result.online) || result.online < 0) throw new Error("Player count unavailable.");
      setPlayers(String(Math.max(1,result.online)));
      setMessage(`Sampled ${result.online} online players. Increase the target for peak hours if needed, then stop the server before applying.`);
    } catch (e) { setMessage(e instanceof Error ? e.message : "Could not sample players. Enter the expected peak manually."); }
    finally { setSampling(false); }
  }
  async function optimize() {
    if (!stopped || busy || !validPlayers || !window.confirm("Apply conservative view and simulation distances? A copy of server.properties will be saved. Start the server again afterwards.")) return;
    setBusy(true); setMessage("");
    try {
      const result = await api.post<{ changes: Record<string, number>; backup: string | null; expectedPlayers: number }>(`/services/${serviceId}/optimize`, {expectedPlayers:Number(players)});
      setMessage(result.backup ? "Saved: " + Object.entries(result.changes).map(([k,v])=>k+"="+v).join(", ") + ". Original: " + result.backup + ". Start the server to apply." : "Existing settings are already at or below the recommended distances.");
    } catch (e) { setMessage(e instanceof Error ? e.message : "Could not optimize."); }
    finally { setBusy(false); }
  }
  return <GlassCard className="p-5"><div className="flex flex-wrap items-center justify-between gap-3"><div className="max-w-xl"><h2 className="font-semibold">Server optimization</h2><p className="mt-1 text-sm text-muted">Reduce chunk workload based on allocated CPU, RAM and expected concurrent players. No worlds or plugins are removed; actual performance depends on the workload.</p></div><button className="btn-primary" disabled={busy||!stopped||!validPlayers} onClick={()=>void optimize()}>{busy?"Optimizing…":"Optimize server"}</button></div><div className="mt-3 flex flex-wrap items-end gap-3"><label className="label">Expected concurrent players<input type="number" min={1} max={10000} step={1} className="input max-w-40" value={players} onChange={e=>setPlayers(e.target.value)} /></label><button type="button" className="btn-ghost" disabled={stopped||sampling||busy} onClick={()=>void samplePlayers()}>{sampling?"Checking…":"Use current player count"}</button></div>{!stopped&&<p className="mt-2 text-xs text-amber-300">Stop the server and wait for confirmation to optimize safely.</p>}{message&&<p role="status" className="mt-3 text-sm">{message}</p>}</GlassCard>;
}
