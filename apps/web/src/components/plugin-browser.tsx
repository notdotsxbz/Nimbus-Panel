"use client";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { GlassCard } from "@/components/glass";
type Hit={project_id:string;title:string;description:string;slug:string;downloads:number;icon_url?:string;author?:string;categories?:string[]};
type Version={id:string;name:string;version_number:string;version_type:string};
function PluginIcon({ hit }: { hit: Hit }) {
 const [failed,setFailed]=useState(false);
 let src="";
 try { const url=new URL(hit.icon_url??""); if(url.protocol==="https:"&&["cdn.modrinth.com","cdn-raw.modrinth.com"].includes(url.hostname))src=url.href; } catch {}
 return <div className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-white/10 bg-white/5 text-lg font-semibold text-sky-200">
 {src&&!failed?<img src={src} alt="" width={56} height={56} loading="lazy" referrerPolicy="no-referrer" className="h-full w-full object-cover" onError={()=>setFailed(true)}/>:hit.title.slice(0,2).toUpperCase()}
 </div>;
}
export function PluginBrowser({serviceId,software,game,mode}:{serviceId:string;software?:string;game?:string;mode?:"plugins"|"mods"}) {
 const modLoader=/^minecraft-(fabric|quilt|forge|neoforge)$/.test(software??"");
 const pluginLoader=/^minecraft-(paper|purpur|spigot|folia)$/.test(software??"");
 const compatible=!mode||(mode==="mods"?modLoader:pluginLoader);
 const label=mode??"plugins & mods";
 const kind=mode==="mods"?"mod":"plugin";
 const [q,setQ]=useState(""),[query,setQuery]=useState(""),[offset,setOffset]=useState(0);
 const [hits,setHits]=useState<Hit[]>([]),[total,setTotal]=useState(0),[loading,setLoading]=useState(true),[error,setError]=useState("");
 const [selected,setSelected]=useState<Hit|null>(null),[versions,setVersions]=useState<Version[]>([]),[version,setVersion]=useState(""),[versionLoading,setVersionLoading]=useState(false);
 const [busy,setBusy]=useState(false),[message,setMessage]=useState("");
 useEffect(()=>{if(q.trim()===query)return;const timer=setTimeout(()=>{setOffset(0);setQuery(q.trim());},300);return()=>clearTimeout(timer);},[q,query]);
 useEffect(()=>{if(!compatible)return;let active=true;setLoading(true);setError("");setSelected(null);
 api.get<{hits:Hit[];total:number}>(`/services/${serviceId}/plugins?q=${encodeURIComponent(query)}&offset=${offset}&mode=${mode??""}`).then(r=>{if(active){setHits(r.hits);setTotal(r.total);}}).catch(e=>{if(active){setHits([]);setError(e.message);}}).finally(()=>{if(active)setLoading(false);});
 return()=>{active=false};},[serviceId,software,game,query,offset,compatible,mode]);
 useEffect(()=>{if(!selected)return;let active=true;setVersionLoading(true);setVersions([]);setVersion("");setMessage("");
 api.get<Version[]>(`/services/${serviceId}/plugins/${selected.project_id}/versions?mode=${mode??""}`).then(v=>{if(active){setVersions(v);setVersion(v[0]?.id??"");}}).catch(e=>{if(active)setMessage(e.message);}).finally(()=>{if(active)setVersionLoading(false);});
 return()=>{active=false};},[serviceId,selected,game,software,mode]);
 const install=async(hit:Hit,versionId?:string)=>{if(busy)return;setBusy(true);setMessage("");
 try {const response=await api.raw(`/services/${serviceId}/plugins/install`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({projectId:hit.project_id,mode,...(versionId?{versionId}:{})})});const data=await response.json();if(!response.ok)throw new Error(data.message||"Install failed");setMessage(`Installed ${data.filename} for Minecraft ${data.gameVersion} (${data.loader}). Restart your server to load it.`);}
 catch(e){setMessage(e instanceof Error?e.message:"Install failed");}finally{setBusy(false);}};
 if(!compatible)return <GlassCard className="p-5"><h2 className="font-semibold">Choose compatible software</h2><p className="mt-2 text-sm text-muted">Use the Software tab to install {mode==="mods"?"Fabric, Quilt, Forge or NeoForge":"Paper, Purpur, Spigot or Folia"} before browsing {label}.</p></GlassCard>;
 return <div className="space-y-4"><GlassCard className="p-5">
 <h2 className="font-semibold">Find {label} on Modrinth</h2><p className="mt-1 text-sm text-muted">Compatible with {software??"your selected software"} · Minecraft {game??"unknown"}. Download & install automatically selects the newest compatible stable release (or a prerelease if none exists). Only install {label} you trust. {mode==="mods"&&"Required dependencies must be installed separately; some mods also need to be installed by players."}</p>
 <form className="mt-4 flex gap-2" onSubmit={e=>{e.preventDefault();setOffset(0);setQuery(q.trim());}}><input className="input flex-1" aria-label={"Search "+label} value={q} maxLength={100} onChange={e=>setQ(e.target.value)} placeholder={"Search "+label+"…"}/><button className="btn-primary" disabled={loading||busy}>Search</button></form>
 {error&&<p role="alert" className="mt-3 text-sm text-red-300">{error}</p>}
 </GlassCard>
 {mode!=="mods"&&<GlassCard className="flex flex-wrap items-center justify-between gap-3 p-5">
 <div className="max-w-xl"><h3 className="font-semibold">GeyserMC & Floodgate</h3><p className="mt-1 text-sm text-muted">Official Bedrock cross-play downloads. Choose the build matching your server software, then upload its JAR through Files. Bedrock also needs a separate UDP port allocation and publishing; installing the plugin alone does not enable Bedrock connections.</p></div>
 <a className="btn-ghost" href="https://geysermc.org/download/" target="_blank" rel="noopener noreferrer">Official downloads ↗</a>
 </GlassCard>}
 {selected&&<GlassCard className="space-y-3 p-5"><div className="flex items-center gap-3"><PluginIcon key={selected.project_id} hit={selected}/><div><h3 className="font-semibold">{selected.title}</h3><p className="text-xs text-muted">Choose compatible release</p></div></div><label className="block text-sm">{kind==="mod"?"Mod":"Plugin"} version<select className="input mt-1 w-full" value={version} onChange={e=>setVersion(e.target.value)} disabled={busy||versionLoading}><option value="">{versionLoading?"Loading versions…":"Select compatible version"}</option>{versions.map(v=><option key={v.id} value={v.id}>{v.name} · {v.version_number} ({v.version_type})</option>)}</select></label><button className="btn-primary" disabled={!version||busy} onClick={()=>void install(selected,version)}>{busy?"Verifying and installing…":"Download & install"}</button></GlassCard>}
 {message&&<GlassCard className="p-4"><p role="status" className="text-sm">{message}</p></GlassCard>}
 {loading?<div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{Array.from({length:6},(_,i)=><GlassCard key={i} className="h-44 animate-pulse bg-white/5"><span className="sr-only">Loading {kind}</span></GlassCard>)}</div>:<div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{hits.map(hit=>
 <GlassCard key={hit.project_id} className="group flex flex-col gap-4 p-5 transition duration-200 hover:-translate-y-0.5 hover:border-sky-300/30">
 <div className="flex items-center gap-3"><PluginIcon hit={hit}/><div className="min-w-0"><h3 className="break-words font-semibold">{hit.title}</h3>{hit.author&&<p className="text-xs text-muted">by {hit.author}</p>}<p className="mt-1 text-xs text-sky-200">{hit.downloads.toLocaleString()} downloads</p></div></div>
 <p className="line-clamp-3 flex-1 text-sm leading-relaxed text-muted">{hit.description}</p>
 <div className="flex flex-wrap gap-1">{hit.categories?.slice(0,3).map(tag=><span key={tag} className="rounded-md border border-white/10 px-2 py-1 text-[11px] text-muted">{tag}</span>)}</div>
 <div className="flex flex-wrap gap-2 border-t border-white/10 pt-3"><button className="btn-primary flex-1" disabled={busy||loading} onClick={()=>void install(hit)}>{busy?"Installing…":"Install"}</button><button className="btn-ghost" disabled={busy} onClick={()=>setSelected(hit)}>Versions</button></div>
 </GlassCard>)}</div>}
 {!loading&&!error&&!hits.length&&<p className="text-muted">No matching compatible plugins or mods.</p>}
 <div className="flex gap-3"><button className="btn-ghost" disabled={!offset||busy||loading} onClick={()=>setOffset(n=>Math.max(0,n-20))}>Previous</button><button className="btn-ghost" disabled={offset+20>=total||busy||loading} onClick={()=>setOffset(n=>n+20)}>Next</button></div>
 </div>;
}



