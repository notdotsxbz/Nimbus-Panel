"use client";
import { confirmDeletion } from "@/components/action-confirmation";
import {useEffect,useState} from "react";
import {api} from "@/lib/api";
const permissions=["power","reinstall","files","console","logs","players","worlds","plugins","properties","software","backups"];
type Grant={userId:string;email:string;permissions:string[]};
export function ServiceAccess({serviceId}:{serviceId:string}){
 const url="/services/"+serviceId+"/access";
 const [rows,setRows]=useState<Grant[]>([]),[email,setEmail]=useState(""),[selected,setSelected]=useState<string[]>([]),[busy,setBusy]=useState(false),[message,setMessage]=useState("");
 useEffect(()=>{let alive=true;api.get<Grant[]>(url).then(r=>{if(alive)setRows(r)}).catch(e=>{if(alive)setMessage(e.message)});return()=>{alive=false}},[url]);
 return <div className="glass-soft rounded-xl p-5 space-y-4"><h2 className="text-lg font-semibold">Shared service access</h2><p className="text-sm text-muted">Invite an existing Nimbus customer by email. Overview is always included. Files, backups, console and plugins can expose or modify server data; grant these only to people you trust. World upload also requires Files. Only the owner can manage access.</p>
 <form className="space-y-3" onSubmit={async e=>{e.preventDefault();setBusy(true);setMessage("");try{setRows(await api.post<Grant[]>(url,{email,permissions:selected}));setEmail("");setSelected([]);setMessage("Access saved");}catch(e){setMessage(e instanceof Error?e.message:"Unable to save access")}finally{setBusy(false)}}}>
 <label className="label">Customer email<input className="input" type="email" required value={email} onChange={e=>setEmail(e.target.value)}/></label>
 <div className="grid sm:grid-cols-3 gap-3"><label className="text-sm"><input type="checkbox" checked disabled/> Overview</label>{permissions.map(p=><label key={p} className="text-sm capitalize"><input type="checkbox" checked={selected.includes(p)} onChange={e=>setSelected(old=>e.target.checked?[...old,p]:old.filter(v=>v!==p))}/> {p}</label>)}</div><button className="btn-primary" disabled={busy}>Save access</button></form>
 {rows.map(r=><div key={r.userId} className="flex flex-wrap items-center gap-3 border-t border-white/10 py-3"><div className="flex-1"><strong>{r.email}</strong><p className="text-xs text-muted">{r.permissions.join(", ")}</p></div><button className="btn-ghost" disabled={busy} onClick={()=>{setEmail(r.email);setSelected(r.permissions.filter(p=>p!=="overview"))}}>Edit</button><button className="btn-danger" disabled={busy} onClick={async()=>{if(!await confirmDeletion("Revoke this customer's access?"))return;setBusy(true);try{setRows(await api.del<Grant[]>(url+"/"+r.userId));setMessage("Access revoked")}catch(e){setMessage(e instanceof Error?e.message:"Unable to revoke")}finally{setBusy(false)}}}>Revoke</button></div>)}{message&&<p role="status" className="text-sm">{message}</p>}</div>
}
export function SharedLogs({serviceId}:{serviceId:string}){
 const [lines,setLines]=useState<string[]>([]),[error,setError]=useState("");
 useEffect(()=>{let active=true;let timer:ReturnType<typeof setTimeout>;const refresh=async()=>{try{const r=await api.get<{lines:string[]}>(`/services/${serviceId}/console/logs?tail=300`);if(active){setLines(r.lines??[]);setError("")}}catch(e){if(active){setLines([]);setError(e instanceof Error?e.message:"Logs unavailable")}}if(active)timer=setTimeout(refresh,5000)};void refresh();return()=>{active=false;clearTimeout(timer)}},[serviceId]);
 return <div className="glass-soft rounded-xl p-4"><h2 className="font-semibold">Live logs</h2>{error&&<p role="alert">{error}</p>}<pre className="mt-3 max-h-[65vh] overflow-auto whitespace-pre-wrap text-xs">{lines.join("\n")}</pre></div>
}
