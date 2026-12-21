"use client";
import { useEffect,useRef,useState } from "react";
import { api, downloadBackup } from "@/lib/api";
import { GlassCard } from "@/components/glass";
type Backup={_id:string;status:string;destination:string;createdAt:string;error?:string};
export function ServiceBackupDownload({serviceId}:{serviceId:string}){
 const [rows,setRows]=useState<Backup[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState("");
 const pending=useRef<string|null>(null);
 useEffect(()=>{let active=true;let timer:ReturnType<typeof setTimeout>;
 const refresh=async()=>{try{const r=await api.get<Backup[]>(`/backups?serviceId=${serviceId}`);if(!active)return;setRows(r);
 const job=r.find(b=>b._id===pending.current);
 if(job?.status==="completed"){pending.current=null;try{await downloadBackup(job._id);}finally{if(active)setBusy(false);}}
 if(job?.status==="failed"){pending.current=null;setBusy(false);setError(job.error??"Backup failed");}
 }catch(e){if(active)setError(e instanceof Error?e.message:"Backup refresh failed");}
 finally{if(active)timer=setTimeout(refresh,3000);}};void refresh();return()=>{active=false;clearTimeout(timer);};},[serviceId]);
 const download=async(id:string)=>{setError("");try{await downloadBackup(id);}catch(e){setError(e instanceof Error?e.message:"Download failed");}};
 const create=async()=>{setBusy(true);setError("");try{const row=await api.post<Backup>("/backups/downloadable",{serviceId});pending.current=row._id;}catch(e){setBusy(false);setError(e instanceof Error?e.message:"Backup failed");}};
 return <GlassCard className="space-y-4 p-5"><h2 className="font-semibold">Download server backup</h2><p className="text-sm text-muted">Creates a TAR archive of this service only. The browser downloads it when the backup completes. For a consistent world snapshot, stop the server first.</p>
 <button className="btn-primary" disabled={busy} onClick={()=>void create()}>{busy?"Creating backup…":"Create & download backup"}</button>{error&&<p role="alert" className="text-red-300 text-sm">{error}</p>}
 <div className="space-y-2">{rows.map(b=><div key={b._id} className="glass-soft flex flex-wrap items-center justify-between gap-2 p-3 text-sm"><span>{new Date(b.createdAt).toLocaleString()} · {b.status} · {b.destination}</span>{b.status==="completed"&&b.destination==="local"&&<button className="btn-ghost" onClick={()=>void download(b._id)}>Download TAR</button>}</div>)}</div></GlassCard>;
}
