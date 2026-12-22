"use client";
import { useEffect, useState } from "react";
import { GlassCard } from "@/components/glass";
import { api } from "@/lib/api";
type Event = {_id:string;actorId?:string;action:string;targetType?:string;targetId?:string;createdAt:string};
export default function AdminActivity(){
  const [page,setPage]=useState(1);
  const [data,setData]=useState<{items:Event[];hasMore:boolean}|null>(null);
  const [error,setError]=useState("");
  useEffect(()=>{
    let active=true;let timer:ReturnType<typeof setTimeout>;
    setData(null);
    const load=async()=>{try{const rows=await api.get<{items:Event[];hasMore:boolean}>("/audit?page="+page);if(active){setData(rows);setError("");}}catch(e){if(active)setError(e instanceof Error?e.message:"Unable to load activity");}finally{if(active)timer=setTimeout(load,10000);}};
    void load();return()=>{active=false;clearTimeout(timer);};
  },[page]);
  return <div className="space-y-5"><header><h1 className="text-2xl font-semibold">Activity</h1><p className="text-sm text-muted">Live admin audit trail</p></header>
  {error&&<p role="alert" className="text-sm text-red-300">{error}</p>}
  <GlassCard className="overflow-x-auto"><table className="w-full text-left text-sm"><thead className="text-muted"><tr><th className="p-3">Time</th><th>Action</th><th>Actor</th><th>Target</th></tr></thead><tbody>{data?.items.map(row=><tr key={row._id} className="border-t border-white/10"><td className="p-3 whitespace-nowrap">{new Date(row.createdAt).toLocaleString()}</td><td className="p-2">{row.action}</td><td className="p-2 font-mono text-xs">{row.actorId??"System"}</td><td className="p-2 text-xs">{row.targetType??"—"} {row.targetId}</td></tr>)}</tbody></table>{!data?.items.length&&<p className="p-5 text-sm text-muted">{data?"No recorded events":"Loading activity…"}</p>}</GlassCard>
  <div className="flex items-center gap-3"><button className="btn-ghost" disabled={page===1} onClick={()=>setPage(p=>p-1)}>Previous</button><span>Page {page}</span><button className="btn-ghost" disabled={!data?.hasMore} onClick={()=>setPage(p=>p+1)}>Next</button></div></div>;
}
