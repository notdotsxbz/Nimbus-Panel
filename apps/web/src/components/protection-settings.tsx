"use client";
import { useEffect,useState } from "react";
import { GlassCard } from "@/components/glass";
import { api } from "@/lib/api";
type Status={enabled:boolean;edge:"active"|"disabled"|"pending"|"error";ready:boolean;edgeError?:string};
export function ProtectionSettings(){
  const [state,setState]=useState<Status>();const [busy,setBusy]=useState(false);const [error,setError]=useState("");
  const load=async()=>{try{setState(await api.get<Status>("/protection/admin"));}catch(e){setError(e instanceof Error?e.message:"Protection status unavailable");}};
  useEffect(()=>{void load();},[]);
  async function toggle(enabled:boolean){
    if(!window.confirm(enabled?"Enable Under Attack Mode? Visitors and administrators will need to verify their browser.":"Disable Under Attack Mode? Basic security will remain enabled."))return;
    setBusy(true);setError("");
    try{setState(await api.patch<Status>("/protection/admin",{enabled}));}
    catch(e){setError(e instanceof Error?e.message:"Unable to update protection");await load();}
    finally{setBusy(false);}
  }
  return <GlassCard className="p-6">
    <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold">DDoS protection · Under Attack Mode</h2>
      <span className={"rounded-full px-3 py-1 text-xs "+(state?.enabled?"bg-emerald-500/15 text-emerald-400":"bg-white/10 text-muted")}>{state?state.enabled?"Protection Active":"Protection Disabled":"Checking protection…"}</span></div>
    <p className="mt-2 text-sm text-muted">Require browser verification across the panel, tighten request limits and activate a hostname-scoped Cloudflare security rule. Basic protection stays active when disabled.</p>
    {state&&<><p className="mt-3 text-sm">Cloudflare edge: <strong>{state.edge}</strong></p>{state.edgeError&&<p role="alert" className="mt-2 text-xs text-amber-300">{state.edgeError}</p>}{!state.ready&&<p className="mt-2 text-xs text-amber-300">Enable Turnstile and connect the panel zone with Cloudflare Zone Read, DNS Read and Config Settings Write permissions first.</p>}
      <div className="mt-4 flex flex-wrap gap-2"><button role="switch" aria-checked={state.enabled} className={state.enabled?"btn-ghost":"btn-primary"} disabled={busy||(!state.enabled&&!state.ready)} onClick={()=>void toggle(!state.enabled)}>{busy?"Updating…":state.enabled?"Disable protection":"Enable protection"}</button>{state.edge==="error"&&<button className="btn-ghost" disabled={busy} onClick={()=>void toggle(state.enabled)}>Retry edge sync</button>}</div></>}
    {error&&<p role="alert" className="mt-3 text-sm text-amber-300">{error}</p>}
  </GlassCard>;
}
