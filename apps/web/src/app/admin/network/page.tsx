"use client";

import { confirmDeletion } from "@/components/action-confirmation";
import { FormEvent, useEffect, useState } from "react";
import { api, currentUser } from "@/lib/api";
import { GlassCard, Toast, useToast } from "@/components/glass";

import { AllocationControls, type AllocationRow } from "@/components/allocation-controls";

export default function AdminNetwork() {
  const [rows, setRows] = useState<AllocationRow[]>([]);
  const [nodes, setNodes] = useState<{ _id: string; name: string; ip: string }[]>([]);
  const [selected,setSelected]=useState<string[]>([]);
  const [domains,setDomains]=useState<string[]>([]);
  const [deleteBusy,setDeleteBusy]=useState(false);
  const [editBusy,setEditBusy]=useState(false);
  const [bulkIp,setBulkIp]=useState("");
  const canManage=["owner","admin"].includes(currentUser()?.role??"");
  const [bulkBusy, setBulkBusy] = useState(false);
  const [manualBusy,setManualBusy]=useState(false);
  const [ip, setIp] = useState("");
  const { show, node } = useToast();

  const load = async (silent=false) => {
    try {
      const res = await api.get<{ items?: AllocationRow[] } | AllocationRow[]>("/allocations");
      setRows(Array.isArray(res) ? res : res.items ?? []);
    } catch (err) {
      if(!silent)show(err instanceof Error ? err.message : "Failed to load allocations", "err");
    }
  };
  useEffect(()=>{
    let active=true;let timer:ReturnType<typeof setTimeout>;
    const refresh=async()=>{if(!document.hidden)await load(true);if(active)timer=setTimeout(refresh,15000);};
    timer=setTimeout(refresh,15000);
    return()=>{active=false;clearTimeout(timer);};
  },[]);


  useEffect(() => {
    void load();
    void api.get<{domain:string|null;legacy?:{domain:string}[]}>("/integrations/minecraft-dns").then(d=>setDomains(Array.from(new Set([d.domain,...(d.legacy??[]).map(x=>x.domain)].filter((v):v is string=>!!v))))).catch(()=>{});
    void api.get<{ _id: string; name: string; ip: string }[]>("/nodes").then(setNodes).catch(() => show("Could not load nodes", "err"));
  }, []);

  const bulk = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if(bulkBusy)return;
    setBulkBusy(true);
    const f=new FormData(e.currentTarget);
    try {
      const result=await api.post<{created:number;skipped:number;hostname:string|null}>("/allocations/bulk",{nodeId:f.get("nodeId"), start:Number(f.get("start")),end:Number(f.get("end")),managedDns:f.get("managedDns")==="on",domain:f.get("domain")||undefined});
      show(`${result.created} ports created, ${result.skipped} existing ports kept`,"ok");
      void load();
    } catch(err){show(err instanceof Error?err.message:"Bulk allocation failed","err");}
    finally{setBulkBusy(false);}
  };

  const selectable=rows.filter(r=>!r.serviceId&&!r.reserved).map(r=>r._id);
  const selectedRows=rows.filter(r=>selected.includes(r._id));
  const selectedFree=selected.filter(id=>selectable.includes(id));
  const editSelected=async(e:FormEvent<HTMLFormElement>)=>{
    e.preventDefault();
    if(!selectedRows.length||editBusy||deleteBusy)return;
    const used=selectedRows.filter(r=>r.serviceId).length;
    if(!window.confirm("Change the advertised IP of "+selectedRows.length+" allocations ("+used+" in use)? Ports, leases and domains stay unchanged. DNS must be updated separately; managed DNS will be disabled for changed rows. This does not migrate servers."))return;
    setEditBusy(true);
    try{
      const result=await api.post<{updated:string[];unchanged:string[];skipped:{id:string;reason:string}[]}>("/allocations/bulk-ip",{ids:selectedRows.map(r=>r._id),ip:bulkIp.trim()});
      setSelected(result.skipped.map(x=>x.id));
      show(result.updated.length+" updated; "+result.unchanged.length+" unchanged; "+result.skipped.length+" skipped"+(result.skipped[0]?" · "+result.skipped[0].reason:""),result.skipped.length?"err":"ok");
      await load();
    }catch(e){show(e instanceof Error?e.message:"Bulk IP change failed","err");}finally{setEditBusy(false);}
  };
  const deleteSelected=async()=>{
    if(!selectedFree.length||deleteBusy||editBusy||!await confirmDeletion("Delete "+selectedFree.length+" unused allocations? Assigned ports and DNS claims will be preserved."))return;
    setDeleteBusy(true);
    try{
      const result=await api.post<{deleted:string[];skipped:{id:string;reason:string}[]}>("/allocations/bulk-delete",{ids:selectedFree});
      setSelected(result.skipped.map(x=>x.id));
      show(result.deleted.length+" deleted; "+result.skipped.length+" skipped"+(result.skipped[0]?" · "+result.skipped[0].reason:""),result.skipped.length?"err":"ok");
      await load();
    }catch(e){show(e instanceof Error?e.message:"Bulk deletion failed","err");}finally{setDeleteBusy(false);}
  };

  const allocate = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if(manualBusy)return;
    setManualBusy(true);
    const f = new FormData(e.currentTarget);
    try {
      const result=await api.post<{managedDns?:boolean;hostname?:string}>("/allocations", {
        nodeId: f.get("nodeId"),
        ip: f.get("ip"),
        hostname: f.get("hostname"),
        port: Number(f.get("port")),
        protocol: f.get("protocol"),
        managedDns: f.get("managedDns")==="on",
      });
      show(result.managedDns ? "Port allocated and DNS confirmed" : "Port allocated; any external DNS must be verified separately", "ok");
      void load();
    } catch (err) {
      show(err instanceof Error ? err.message : "Allocation failed", "err");
    } finally {setManualBusy(false);}
  };

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold">Allocations</h1>
        <p className="mt-1 text-sm text-muted">
          Create a port and optionally give it a public DNS hostname. The hostname is shown to customers instead of the raw IP.
        </p>
      </header>

      <GlassCard className="p-5 space-y-3">
        <h2 className="font-semibold">Automated Minecraft port pool</h2>
        <p className="text-sm text-muted">Create a TCP range in one step. New servers automatically lease a free port. Managed DNS uses your configured Minecraft Cloudflare zone, and follows verified changes to the configured node IP. For AWS nodes using a private agent IP, the opted-in pool also follows public IPv4 reported by instance metadata.</p>
        <form onSubmit={bulk} className="grid gap-3 sm:grid-cols-3">
          <label className="text-sm">Node<select name="nodeId" required className="input mt-1 w-full"><option value="">Select node</option>{nodes.map(n=><option key={n._id} value={n._id}>{n.name}</option>)}</select></label>
          <label className="text-sm">First port<input name="start" type="number" min={1024} max={65535} defaultValue={4001} required className="input mt-1 w-full"/></label>
          <label className="text-sm">Last port<input name="end" type="number" min={1024} max={65535} defaultValue={4050} required className="input mt-1 w-full"/></label>
          <label className="text-sm sm:col-span-3">Managed DNS suffix<select name="domain" className="input mt-1 w-full"><option value="">Current default</option>{domains.map(d=><option key={d} value={d}>{d}</option>)}</select><span className="text-xs text-muted">Add or switch a validated domain in Admin Settings first.</span></label>
          <label className="flex items-center gap-2 text-sm sm:col-span-2"><input name="managedDns" type="checkbox" defaultChecked/> Create and maintain node DNS automatically</label>
          <button disabled={bulkBusy} className="btn-primary">{bulkBusy?"Creating…":"Create port pool"}</button>
        </form>
        <p className="text-xs text-muted">Existing allocations are preserved. Allow your chosen game ports in the node firewall/security group. DNS-only addresses do not provide DDoS protection.</p>
      </GlassCard>
      <GlassCard className="p-5">
        <details className="mb-4 rounded-xl border border-white/10 p-3 text-sm">
          <summary className="cursor-pointer font-medium">How to set up Minecraft allocations</summary>
          <ol className="mt-3 list-decimal space-y-2 pl-5 text-muted">
            <li>Choose the compute node that will run the game server and use its current public IPv4 address (not its private agent address).</li>
            <li>Choose one unused TCP port, such as 4001. Create one allocation per Java server. For a public game server, permit that game port in the node's cloud security group and host firewall. Keep agent port 7443 private to the panel.</li>
            <li>Configure a DNS hostname and enter it here. Minecraft customers see only that hostname and port, or a missing-hostname warning. DNS-only records expose the origin IP; use a compatible game proxy for DDoS protection.</li>
            <li>Click Allocate before assigning the Minecraft service on the same node. New supported Java Minecraft installations automatically lease a free TCP allocation. Check the server Overview for its address and port.</li>
          </ol>
          <p className="mt-3 text-xs text-muted">Managed DNS creates a DNS-only A record for the supplied hostname in a configured suffix. External hostnames and firewall rules must be configured separately. Already installed servers may need a planned reinstall or migration to publish a new port; download a backup first.</p>
        </details>
        <form onSubmit={allocate} className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          <div className="col-span-2 sm:col-span-1">
            <label className="label" htmlFor="a-node">Node</label>
            <select id="a-node" name="nodeId" required className="input" onChange={e => setIp(nodes.find(n => n._id === e.target.value)?.ip ?? "")}><option value="">Select node</option>{nodes.map(n => <option key={n._id} value={n._id}>{n.name}</option>)}</select>
          </div>
          <div>
            <label className="label" htmlFor="a-ip">IP</label>
            <input id="a-ip" name="ip" required className="input" placeholder="103.45.67.89" value={ip} onChange={e => setIp(e.target.value)} />
          </div>
          <div>
            <label className="label" htmlFor="a-port">Port</label>
            <input id="a-port" name="port" type="number" min={1024} max={65535} required className="input" />
          </div>
          <div>
            <label className="label" htmlFor="a-proto">Protocol</label>
            <select id="a-proto" name="protocol" className="input">
              <option value="tcp">TCP</option>
              <option value="udp">UDP</option>
            </select>
          </div>
          <div className="col-span-2"><label className="label" htmlFor="a-hostname">Public domain (optional)</label><input id="a-hostname" name="hostname" className="input" placeholder="play.example.com" /><p className="mt-1 text-xs text-muted">Required to display the Minecraft join address. Choose a hostname in a configured suffix to create managed DNS. For external DNS, uncheck the option and verify your record separately.</p></div>
          <label className="col-span-2 flex items-center gap-2 text-sm"><input name="managedDns" type="checkbox" defaultChecked/> Create and maintain DNS automatically (when a hostname is supplied)</label>
          <div className="flex items-end">
            <button disabled={manualBusy} className="btn-primary w-full">{manualBusy?"Allocating…":"Allocate"}</button>
          </div>
        </form>
      </GlassCard>

      <GlassCard className="overflow-x-auto">
        {canManage&&<div className="flex flex-wrap items-center gap-3 p-4"><span className="text-sm text-muted">{selectedRows.length} selected · {selectedFree.length} deletable</span><button className="btn-ghost" disabled={deleteBusy||editBusy} onClick={()=>setSelected(selectable.slice(0,500))}>Select free ports (up to 500)</button><button className="btn-ghost" disabled={deleteBusy||editBusy} onClick={()=>setSelected(rows.slice(0,500).map(r=>r._id))}>Select all (up to 500)</button><button className="btn-ghost" disabled={deleteBusy||editBusy} onClick={()=>setSelected([])}>Clear</button><button className="btn-danger" disabled={!selectedFree.length||deleteBusy||editBusy} onClick={()=>void deleteSelected()}>{deleteBusy?"Deleting…":"Delete selected"}</button></div>}
        {canManage&&<form onSubmit={editSelected} className="flex flex-wrap items-end gap-3 border-t border-white/10 px-4 pb-4 pt-3">
          <label className="text-sm">New allocation IP<input className="input mt-1" value={bulkIp} onChange={e=>setBulkIp(e.target.value)} placeholder="IPv4 or IPv6" required disabled={editBusy}/></label>
          <button className="btn-primary" disabled={!selectedRows.length||!bulkIp.trim()||editBusy||deleteBusy}>{editBusy?"Updating…":"Change selected IPs"}</button>
          <p className="w-full text-xs text-muted">Assigned allocations can be edited without unassigning them. This changes advertised metadata only; verify the node, routing and DNS separately. Changed rows become manually managed.</p>
        </form>}
        <table className="w-full min-w-[560px] text-sm">
          <thead>
            <tr className="border-b border-white/10 text-left text-xs uppercase tracking-wider text-muted">
              {canManage&&<th className="px-4 py-3">Select</th>}
              <th className="px-5 py-3 font-medium">Address</th>
              <th className="px-5 py-3 font-medium">Node</th>
              <th className="px-5 py-3 font-medium">Protocol</th>
              <th className="px-5 py-3 font-medium">Assigned</th>
              <th className="px-5 py-3 text-right font-medium">Action</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r._id} className="border-b border-white/5 last:border-0">
                {canManage&&<td className="px-4 py-3"><input type="checkbox" aria-label={"Select port "+r.port} disabled={deleteBusy||editBusy||(!selected.includes(r._id)&&selected.length>=500)} checked={selected.includes(r._id)} onChange={e=>setSelected(v=>e.target.checked&&v.length<500?[...v,r._id]:v.filter(id=>id!==r._id))}/></td>}
                <td className="tnum px-5 py-3 font-mono">{r.hostname ?? r.ip}:{r.port}{r.hostname && <div className="text-xs text-muted">{r.ip}</div>}</td>
                <td className="px-5 py-3 text-muted">{typeof r.nodeId === "object" ? r.nodeId?.name : "—"}</td>
                <td className="px-5 py-3 uppercase text-xs">{r.protocol}</td>
                <td className="px-5 py-3 text-xs text-muted">{r.serviceId ? "in use" : "free"}</td>
                <td className="px-5 py-3 text-right">
                  {["owner", "admin"].includes(currentUser()?.role ?? "") && <AllocationControls row={r} rows={rows} onChange={() => void load()} />}
                </td>
              </tr>
            ))}
            {rows.length === 0 ? (
              <tr><td colSpan={canManage?6:5} className="px-5 py-10 text-center text-muted">No allocations yet</td></tr>
            ) : null}
          </tbody>
        </table>
      </GlassCard>

      {node}
    </div>
  );
}


