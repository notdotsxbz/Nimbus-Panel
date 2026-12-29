"use client";
import {useEffect,useState} from "react";
import {api} from "@/lib/api";
import {GlassCard} from "@/components/glass";
type Service={_id:string;name:string};
type Entry={id:string;path:string;expiresAt:string};
type Group={service:Service;entries?:Entry[];error?:string};
export default function RecycleBin(){
 const [groups,setGroups]=useState<Group[]>([]),[loading,setLoading]=useState(true),[error,setError]=useState(""),[revision,setRevision]=useState(0),[busy,setBusy]=useState("");
 useEffect(()=>{
  let alive=true;setError("");setLoading(true);setGroups([]);
  async function load(){
   try{
    const raw=await api.get<Service[]|{items?:Service[]}>("/services");
    const services=Array.isArray(raw)?raw:raw.items??[];
    for(let i=0;i<services.length&&alive;i+=4){
     const chunk=await Promise.all(services.slice(i,i+4).map(async service=>{
      try{const r=await api.get<{entries:Entry[]}>(`/services/${service._id}/files/recycle`);return {service,entries:r.entries??[]};}
      catch(e){return {service,error:e instanceof Error?e.message:"Recycle bin unavailable"};}
     }));
     if(alive)setGroups(v=>[...v,...chunk]);
    }
   }catch(e){if(alive)setError(e instanceof Error?e.message:"Service list unavailable");}
   finally{if(alive)setLoading(false);}
  }
  void load();return()=>{alive=false;};
 },[revision]);
 const restore=async(serviceId:string,id:string)=>{
  if(busy)return;setBusy(serviceId+id);setError("");
  try{await api.post(`/services/${serviceId}/files/recycle/restore`,{id});setGroups(groups=>groups.map(g=>g.service._id===serviceId?{...g,entries:g.entries?.filter(e=>e.id!==id)}:g));}
  catch(e){setError(e instanceof Error?e.message:"Restore failed");}
  finally{setBusy("");}
 };
 return <div className="space-y-4"><header className="flex flex-wrap items-center justify-between"><div><h1 className="text-2xl font-semibold">My recycle bin</h1><p className="mt-1 text-sm text-muted">Deleted files across your accessible services. Items expire 24 hours after deletion.</p></div><button disabled={loading||!!busy} className="btn-ghost" onClick={()=>setRevision(v=>v+1)}>Refresh</button></header>{error&&<p role="alert" className="text-err">{error}</p>}{loading&&<p role="status" className="text-sm text-muted">Checking service recycle bins…</p>}{!loading&&!groups.some(g=>g.entries?.length||g.error)&&<GlassCard className="p-5 text-muted">No deleted files found.</GlassCard>}{groups.filter(g=>g.entries?.length||g.error).map(group=><GlassCard key={group.service._id} className="space-y-2 p-4"><h2 className="font-semibold">{group.service.name}</h2>{group.error?<p className="text-sm text-err">Could not check this service: {group.error}</p>:group.entries?.map(item=><div key={item.id} className="flex flex-wrap items-center gap-2 border-t border-white/10 pt-2"><div className="min-w-0 flex-1"><p className="break-all text-sm">{item.path}</p><p className="text-xs text-muted">Expires {new Date(item.expiresAt).toLocaleString()}</p></div><button className="btn-ghost" disabled={!!busy} onClick={()=>void restore(group.service._id,item.id)}>Restore</button></div>)}</GlassCard>)}</div>;
}
