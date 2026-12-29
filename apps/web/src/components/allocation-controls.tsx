"use client";

import { confirmDeletion } from "@/components/action-confirmation";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { GlassCard } from "@/components/glass";

export type AllocationRow = {
  _id: string; ip: string; hostname?: string; port: number; protocol: string;
  nodeId: { _id?: string; name?: string } | string;
  serviceId?: { _id?: string; name?: string; type?: string } | string | null;
  reserved: boolean;
};
const idOf = (value: AllocationRow["nodeId"] | AllocationRow["serviceId"]) => typeof value === "string" ? value : value?._id;

export function AllocationControls({ row, rows, onChange, serviceId, nodeId }: {
  row?: AllocationRow; rows: AllocationRow[]; onChange: () => void; serviceId?: string; nodeId?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [ip, setIp] = useState(row?.ip ?? "");
  const [hostname, setHostname] = useState(row?.hostname ?? "");
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const owner = serviceId ?? idOf(row?.serviceId);
  const compute = nodeId ?? idOf(row?.nodeId);
  const candidates = rows.filter(a => a._id !== row?._id && idOf(a.nodeId) === compute && a.protocol === "tcp" && !a.reserved && !a.serviceId);
  const run = async (fn: () => Promise<unknown>, success: string) => {
    setBusy(true); setNotice("");
    try { await fn(); setNotice(success); setEditing(false); onChange(); }
    catch (err) { setNotice(err instanceof Error ? err.message : "Request failed"); }
    finally { setBusy(false); }
  };
  return <div className="space-y-2 text-left">
    {row && <div className="flex flex-wrap gap-2">
      <button type="button" className="btn-ghost text-xs" disabled={busy} onClick={() => { setIp(row.ip); setHostname(row.hostname ?? ""); setEditing(v => !v); }}>Edit IP / domain</button>
      {!row.serviceId && !row.reserved && <button type="button" className="btn-danger text-xs" disabled={busy} onClick={async () => { if (await confirmDeletion("Delete this unused allocation?")) void run(() => api.del("/allocations/" + row._id), "Allocation deleted"); }}>Delete</button>}
    </div>}
    {editing && row && <form className="grid gap-2" onSubmit={e => { e.preventDefault(); void run(() => api.patch("/allocations/" + row._id, { ip, hostname }), "Allocation updated. Verify DNS separately."); }}>
      <label className="text-xs">Public IP<input className="input" value={ip} onChange={e => setIp(e.target.value)} required /></label>
      <label className="text-xs">Public domain<input className="input" value={hostname} onChange={e => setHostname(e.target.value)} /></label>
      <button className="btn-primary text-xs" disabled={busy}>Save allocation</button>
    </form>}
    {owner && (!row || row.protocol === "tcp") && (serviceId || typeof row?.serviceId === "object" && row?.serviceId?.type === "minecraft") && <div className="flex flex-wrap gap-2">
      <select aria-label="Replacement allocation" className="input min-w-40 text-xs" value={selected} onChange={e => setSelected(e.target.value)}>
        <option value="">Select free TCP port</option>{candidates.map(a => <option key={a._id} value={a._id}>{a.hostname || a.ip}:{a.port}</option>)}
      </select>
      <button type="button" className="btn-ghost text-xs" disabled={busy || !selected} onClick={() => { if (window.confirm("Replace the Minecraft allocation? The server will restart using the new port. Download a backup first. Existing files are retained.")) void run(() => api.post("/services/" + owner + "/replace-allocation", { allocationId: selected }), "Replacement queued. Check service installation status."); }}>Replace allocation</button>
    </div>}
    {notice && <p role="status" className="text-xs text-muted">{notice}</p>}
  </div>;
}

export function AdminServiceAllocations({ serviceId, nodeId, minecraft }: { serviceId: string; nodeId: string; minecraft: boolean }) {
  const [rows, setRows] = useState<AllocationRow[]>([]);
  const [error, setError] = useState("");
  const load = () => { void api.get<AllocationRow[]>("/allocations").then(data => { setRows(data); setError(""); }).catch(e => setError(e.message)); };
  useEffect(() => { load(); const timer=setInterval(()=>{if(!document.hidden)load();},10000);return()=>clearInterval(timer); }, [serviceId]);
  const assigned = rows.filter(a => idOf(a.serviceId) === serviceId);
  return <GlassCard className="space-y-3 p-5">
    <div className="flex items-center justify-between"><h2 className="font-semibold">Manage allocations</h2><button className="btn-ghost text-xs" onClick={load}>Refresh</button></div>
    {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
    {assigned.map(a => <div key={a._id} className="space-y-2 rounded-xl border border-white/10 p-3"><p className="font-mono text-sm">{a.hostname || "No domain"} · {a.ip}:{a.port}</p><AllocationControls row={a} rows={rows} onChange={load} serviceId={minecraft ? serviceId : undefined} /></div>)}
    {!assigned.length && !error && <p className="text-sm text-muted">No assigned allocation.</p>}
    {minecraft && !assigned.length && <AllocationControls rows={rows} onChange={load} serviceId={serviceId} nodeId={nodeId} />}
    <p className="text-xs text-muted">Assigned ports cannot be deleted. Replace the allocation first, then delete the old free port in Admin → Allocations. IP/domain edits do not change DNS records or firewall rules.</p>
  </GlassCard>;
}
