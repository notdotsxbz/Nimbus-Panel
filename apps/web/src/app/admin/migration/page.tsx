"use client";
import {useEffect,useState} from "react";
import {api} from "@/lib/api";
import {GlassCard} from "@/components/glass";
import {confirmDeletion} from "@/components/action-confirmation";
type Service={_id:string;name:string;status:string;ramMb:number;diskGb:number;nodeId:string|{_id:string};migrationTargetId?:string;migrationSourceNodeId?:string};
type Capacity={nodeId:string;name:string};
type Migration={pending:boolean;sourceNodeId?:string;targetNodeId?:string;sourceCleanupNodeId?:string;busy?:boolean};
export default function MigrationPage(){
 const [services,setServices]=useState<Service[]>([]),[id,setId]=useState(""),[target,setTarget]=useState(""),[nodes,setNodes]=useState<Capacity[]>([]),[migration,setMigration]=useState<Migration|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(""),[note,setNote]=useState("");
 const selected=services.find(s=>s._id===id);
 const load=async()=>{const raw=await api.get<Service[]|{items?:Service[]}>("/services");setServices(Array.isArray(raw)?raw:raw.items??[]);};
 useEffect(()=>{void load().catch(e=>setError(e.message));},[]);
 useEffect(()=>{let alive=true;setMigration(null);setTarget("");setNodes([]);if(selected){
  void api.get<Migration>(`/services/${id}/migration`).then(r=>{if(alive)setMigration(r);}).catch(e=>{if(alive)setError(e.message);});
  void api.get<Capacity[]>(`/nodes/capacity?ramMb=${selected.ramMb}&diskGb=${selected.diskGb}`).then(r=>{if(alive)setNodes(r.filter(n=>n.nodeId!==(typeof selected.nodeId==="string"?selected.nodeId:selected.nodeId._id)));}).catch(e=>{if(alive)setError(e.message);});
 }return()=>{alive=false;};},[id,selected?.ramMb,selected?.diskGb]);
 const action=async(op:"begin"|"complete"|"cancel"|"finalize")=>{
  if(!id||busy)return;
  if((op==="complete"||op==="finalize")&&!await confirmDeletion(op==="complete"?"Switch this service to the verified destination? The stopped source is retained.":"Remove the stopped source container and release its allocations? Original files are retained."))return;
  setBusy(true);setError("");setNote("");
  try{const r=await api.post<{note?:string}>(`/services/${id}/migration${op==="begin"?"":"/"+op}`,op==="begin"?{targetNodeId:target}:{});setNote(r.note??"Migration state updated");setMigration(await api.get<Migration>(`/services/${id}/migration`));await load();}
  catch(e){setError(e instanceof Error?e.message:"Migration operation failed");}
  finally{setBusy(false);}
 };
 return <div className="space-y-4"><header><h1 className="text-2xl font-semibold">Node migration</h1><p className="text-sm text-muted">Offline, verified migration. The operator transfers the data; Nimbus verifies both copies before switching the panel assignment.</p></header><GlassCard className="space-y-4 p-5">
 <label className="label" htmlFor="migration-service">Service</label><select className="input" id="migration-service" disabled={busy} value={id} onChange={e=>setId(e.target.value)}><option value="">Select service</option>{services.filter(s=>s.status==="suspended"||s.migrationTargetId||s.migrationSourceNodeId).map(s=><option key={s._id} value={s._id}>{s.name} · {s.status}</option>)}</select>
 {error&&<p role="alert" className="text-err">{error}</p>}{note&&<p role="status" className="text-sm text-emerald-400">{note}</p>}
 {selected&&migration?.pending?<div className="space-y-3"><h2 className="font-semibold">Copy data between nodes</h2><p className="text-sm">Source node: {migration.sourceNodeId}</p><p className="text-sm">Destination node: {migration.targetNodeId}</p><p className="text-sm text-muted">With both service containers stopped, copy the service directory and the private recycle directory (if present) using trusted SSH/rsync. Preserve ownership, modes, symlinks and contents. Do not delete the source or overwrite unrelated destination data.</p><pre className="overflow-x-auto text-xs">/var/lib/nimbus/services/{id}{"\n"}/var/lib/nimbus/file-recycle/{id}</pre><p className="text-xs text-muted">Custom addresses and local backup records must be resolved before migration. Verification can take several minutes.</p><div className="flex flex-wrap gap-2"><button className="btn-primary" disabled={busy||migration.busy} onClick={()=>void action("complete")}>{busy?"Working…":"Verify copies and switch"}</button><button className="btn-ghost" disabled={busy||migration.busy} onClick={()=>void action("cancel")}>Cancel migration</button></div></div>:migration?.sourceCleanupNodeId?<div className="space-y-2"><p className="text-sm">Destination selected. Use Retry installation in Admin → Services. Verify that customer data is available before releasing source resources.</p><button className="btn-danger" disabled={busy} onClick={()=>void action("finalize")}>Finalize source cleanup</button></div>:selected&&migration?<div className="space-y-2"><label className="label" htmlFor="migration-node">Target node</label><select id="migration-node" className="input" value={target} onChange={e=>setTarget(e.target.value)} disabled={busy}><option value="">Select healthy destination</option>{nodes.map(n=><option key={n.nodeId} value={n.nodeId}>{n.name}</option>)}</select><button className="btn-primary" disabled={busy||!target} onClick={()=>void action("begin")}>Prepare migration</button></div>:<p className="text-sm text-muted">Suspend a service in Admin → Services before starting.</p>}
 </GlassCard></div>;
}
