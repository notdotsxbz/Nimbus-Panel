"use client";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { GlassCard } from "@/components/glass";
type Hit={project_id:string;title:string;description:string;slug:string;downloads:number};
type Version={id:string;name:string;version_number:string;version_type:string};
export function PluginBrowser({serviceId,software,game}:{serviceId:string;software?:string;game?:string}) {
 const [q,setQ]=useState(""),[query,setQuery]=useState(""),[offset,setOffset]=useState(0);
 const [hits,setHits]=useState<Hit[]>([]),[total,setTotal]=useState(0),[loading,setLoading]=useState(true),[error,setError]=useState("");
 const [selected,setSelected]=useState<Hit|null>(null),[versions,setVersions]=useState<Version[]>([]),[version,setVersion]=useState(""),[versionLoading,setVersionLoading]=useState(false);
 const [busy,setBusy]=useState(false),[message,setMessage]=useState("");
 useEffect(()=>{let active=true;setLoading(true);setError("");setSelected(null);
 api.get<{hits:Hit[];total:number}>(`/services/${serviceId}/plugins?q=${encodeURIComponent(query)}&offset=${offset}`).then(r=>{if(active){setHits(r.hits);setTotal(r.total);}}).catch(e=>{if(active){setHits([]);setError(e.message);}}).finally(()=>{if(active)setLoading(false);});
 return()=>{active=false};},[serviceId,software,game,query,offset]);
 useEffect(()=>{if(!selected)return;let active=true;setVersionLoading(true);setVersions([]);setVersion("");setMessage("");
 api.get<Version[]>(`/services/${serviceId}/plugins/${selected.project_id}/versions`).then(v=>{if(active){setVersions(v);setVersion(v[0]?.id??"");}}).catch(e=>{if(active)setMessage(e.message);}).finally(()=>{if(active)setVersionLoading(false);});
 return()=>{active=false};},[serviceId,selected,game,software]);
 const install=async(hit:Hit,versionId?:string)=>{if(busy)return;setBusy(true);setMessage("");
 try {const response=await api.raw(`/services/${serviceId}/plugins/install`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({projectId:hit.project_id,...(versionId?{versionId}:{})})});const data=await response.json();if(!response.ok)throw new Error(data.message||"Install failed");setMessage(`Installed ${data.filename} for Minecraft ${data.gameVersion} (${data.loader}). Restart your server to load it.`);}
 catch(e){setMessage(e instanceof Error?e.message:"Install failed");}finally{setBusy(false);}};
 return <div className="space-y-4"><GlassCard className="p-5">
 <h2 className="font-semibold">Find plugins on Modrinth</h2><p className="mt-1 text-sm text-muted">Compatible with {software??"your selected software"} · Minecraft {game??"unknown"}. Download & install automatically selects the newest compatible stable release (or a prerelease if none exists). Only install plugins you trust.</p>
 <form className="mt-4 flex gap-2" onSubmit={e=>{e.preventDefault();setOffset(0);setQuery(q.trim());}}><input className="input flex-1" aria-label="Search plugins" value={q} onChange={e=>setQ(e.target.value)} placeholder="Search plugins…"/><button className="btn-primary" disabled={loading||busy}>Search</button></form>
 {error&&<p role="alert" className="mt-3 text-sm text-red-300">{error}</p>}
 </GlassCard>
 {selected&&<GlassCard className="space-y-3 p-5"><h3 className="font-semibold">{selected.title}</h3><label className="block text-sm">Plugin version<select className="input mt-1 w-full" value={version} onChange={e=>setVersion(e.target.value)} disabled={busy||versionLoading}><option value="">{versionLoading?"Loading versions…":"Select compatible version"}</option>{versions.map(v=><option key={v.id} value={v.id}>{v.name} · {v.version_number} ({v.version_type})</option>)}</select></label><button className="btn-primary" disabled={!version||busy} onClick={()=>void install(selected,version)}>{busy?"Verifying and installing…":"Download & install"}</button></GlassCard>}
 {message&&<GlassCard className="p-4"><p role="status" className="text-sm">{message}</p></GlassCard>}
 {loading?<p className="text-muted">Loading plugins…</p>:<div className="grid gap-3 md:grid-cols-2">{hits.map(hit=><GlassCard key={hit.project_id} className="flex flex-col gap-2 p-5"><h3 className="font-semibold">{hit.title}</h3><p className="text-sm text-muted flex-1">{hit.description}</p><div className="flex items-center justify-between gap-2"><span className="text-xs text-muted">{hit.downloads.toLocaleString()} downloads</span><div className="flex flex-wrap gap-2"><button className="btn-primary" disabled={busy||loading} onClick={()=>void install(hit)}>{busy?"Installing…":"Download & install"}</button><button className="btn-ghost" disabled={busy} onClick={()=>setSelected(hit)}>Choose version</button></div></div></GlassCard>)}</div>}
 {!loading&&!error&&!hits.length&&<p className="text-muted">No matching compatible plugins.</p>}
 <div className="flex gap-3"><button className="btn-ghost" disabled={!offset||busy||loading} onClick={()=>setOffset(n=>Math.max(0,n-20))}>Previous</button><button className="btn-ghost" disabled={offset+20>=total||busy||loading} onClick={()=>setOffset(n=>n+20)}>Next</button></div>
 </div>;
}
