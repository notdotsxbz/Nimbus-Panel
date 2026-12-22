"use client";
import {useCallback,useEffect,useState} from "react";
import {api} from "@/lib/api";
import {GlassCard} from "@/components/glass";

type WorldInfo={name:string;seed:string;folders:string[];stopped:boolean};
export function MinecraftWorlds({serviceId,stopped,browse}:{serviceId:string;stopped:boolean;browse:(path:string)=>void}){
 const [info,setInfo]=useState<WorldInfo|null>(null),[seed,setSeed]=useState(""),[busy,setBusy]=useState(false),[message,setMessage]=useState("");
 const base="/services/"+serviceId+"/worlds";
 const load=useCallback(async()=>{try{const r=await api.get<WorldInfo>(base);setInfo(r);setSeed(r.seed);}catch(e){setMessage(e instanceof Error?e.message:"World information unavailable");}},[base]);
 useEffect(()=>{void load();},[load]);
 const act=async(path:string,body:object)=>{setBusy(true);setMessage("");try{const r=await api.post<{message:string}>(base+path,body);await load();setMessage(r.message);}catch(e){setMessage(e instanceof Error?e.message:"World operation failed");}finally{setBusy(false);}};
 const upload=async(files:File[])=>{
  if(!files.length||!stopped||info?.stopped!==true)return;
  const paths=files.map(f=>f.webkitRelativePath.split("/"));
  if(files.length>10000||files.some((f,i)=>f.size>100*1024*1024||paths[i].length<2||paths[i].some(x=>!x||x==="."||x===".."||/[\\\x00]/.test(x))||paths[i][0]!==paths[0][0])){setMessage("Choose one valid world folder (up to 10,000 files, 100 MiB per file).");return;}
  if(!paths.some(p=>p.length===2&&p[1]==="level.dat")){setMessage("Select a Minecraft world folder containing level.dat.");return;}
  if(!confirm("Upload this world into a new staging folder? It will not replace your active world."))return;
  const dest="/world-import-"+crypto.randomUUID();
  setBusy(true);setMessage("Preparing upload…");
  try{
   const root=await api.get<{entries:{name:string}[]}>(`/services/${serviceId}/files?path=%2F`);
   if(root.entries.some(e=>"/"+e.name===dest))throw new Error("Import folder already exists");
   await api.post(`/services/${serviceId}/files/mkdir`,{path:dest});
   const dirs=new Set([dest]);
   for(let i=0;i<files.length;i++){
    const parts=paths[i].slice(1);let dir=dest;
    for(const segment of parts.slice(0,-1)){dir+="/"+segment;if(!dirs.has(dir)){await api.post(`/services/${serviceId}/files/mkdir`,{path:dir});dirs.add(dir);}}
    const response=await api.raw(`/services/${serviceId}/files/upload?path=${encodeURIComponent(dir+"/"+parts.at(-1))}`,{method:"POST",headers:{"content-type":"application/octet-stream"},body:files[i]});
    if(!response.ok)throw new Error("Upload failed for "+files[i].name);
    setMessage("Uploaded "+(i+1)+" / "+files.length);
   }
   setMessage("World imported into "+dest+". While stopped, archive the active world, then rename the staged folder to the active world name using Files.");
  }catch(e){setMessage((e instanceof Error?e.message:"Upload failed")+". Partial files may remain in "+dest+". Inspect Files before retrying.");}finally{setBusy(false);}
 };
 const ready=stopped&&info?.stopped===true&&!busy;
 return <div className="space-y-4"><GlassCard className="space-y-3 p-5"><h2 className="text-lg font-semibold">World settings</h2><p className="text-sm text-muted">Stop your server and download a backup before changing worlds. A new seed affects newly generated worlds only.</p>{info&&<><p className="text-sm">Active world: <strong>{info.name}</strong></p><label className="label">Seed<input className="input" value={seed} maxLength={128} onChange={e=>setSeed(e.target.value)}/></label><button className="btn-primary" disabled={!ready} onClick={()=>void act("/seed",{seed})}>Save seed</button></>}<button className="btn-ghost ml-2" disabled={busy} onClick={()=>void load()}>Check world status</button></GlassCard>
 <GlassCard className="space-y-3 p-5"><h2 className="font-semibold">World folders</h2>{info?.folders.map(name=><div key={name} className="flex flex-wrap items-center gap-2 rounded-xl border border-white/10 p-3"><span className="flex-1 font-mono text-sm">{name}</span><button className="btn-ghost" onClick={()=>browse("/"+name)}>Browse</button><button className="btn-ghost" disabled={!ready} onClick={()=>{if(confirm("Archive "+name+"? This moves the folder out of the active world path. Download a backup first."))void act("/archive",{name});}}>Archive</button></div>)}<button className="btn-ghost" disabled={!ready||!info?.folders.length} onClick={()=>{if(confirm("Archive all active world folders for regeneration on next start? Existing data will be retained in archive folders."))void act("/regenerate",{});}}>Regenerate on next start</button><button className="btn-ghost ml-2" onClick={()=>browse("/")}>Upload / manage world files</button><label className="mt-4 block text-sm">Import world folder<input className="mt-2 block text-xs" type="file" multiple {...{webkitdirectory:""}} disabled={!ready} onChange={e=>{void upload(Array.from(e.target.files??[]));e.target.value="";}}/></label><p className="text-xs text-muted">Folder import stages a new world without overwriting existing files. Upload individual world files with Files (100 MiB per file). Archives remain in your service storage and can be restored manually while stopped. No automatic ZIP extraction.</p></GlassCard>{message&&<p role="status" className="rounded-lg bg-white/5 p-3 text-sm">{message}</p>}</div>;
}
