"use client";
import { useEffect,useState } from "react";
import Link from "next/link";
import { api } from "@/lib/api";
type Status={state:string;maintenance:boolean;checkedAt:string;nodes:{key:string;state:string;uptime:number|null;observations:number}[];incidents:{at:string;state:string}[]};
export default function StatusPage(){
 const [status,setStatus]=useState<Status|null>(null),[error,setError]=useState("");
 useEffect(()=>{let active=true;let timer:ReturnType<typeof setTimeout>;const poll=async()=>{try{const data=await api.get<Status>("/operations/status");if(active){setStatus(data);setError("");}}catch{if(active)setError("Status data is temporarily unavailable.");}finally{if(active)timer=setTimeout(poll,60000);}};void poll();return()=>{active=false;clearTimeout(timer);};},[]);
 return <main className="mx-auto max-w-3xl space-y-6 px-5 py-16"><header className="flex items-center justify-between"><div><p className="text-sm text-muted">Nimbus infrastructure</p><h1 className="text-3xl font-semibold">Service status</h1></div><Link className="btn-ghost" href="/">Back to panel</Link></header>
 {error?<p role="alert" className="rounded-2xl border border-amber-400/30 p-5 text-amber-300">{error}</p>:!status?<p role="status">Checking infrastructure…</p>:<>
 <div className="glass rounded-2xl p-6"><h2 className={"capitalize text-xl font-semibold "+(status.state==="operational"?"text-emerald-300":"text-amber-300")}>{status.state==="operational"?"All observed nodes operational":status.state}</h2><p className="mt-2 text-sm text-muted">Checked {new Date(status.checkedAt).toLocaleString()}</p></div>
 <section className="glass rounded-2xl p-5"><h2 className="font-semibold">Compute nodes</h2>{!status.nodes.length&&<p className="text-sm text-muted mt-2">No public node observations yet.</p>}{status.nodes.map(n=><div key={n.key} className="border-t border-white/10 mt-3 pt-3 flex items-center justify-between gap-3"><div><p>Compute {n.key.toUpperCase()}</p><p className="text-xs text-muted">{n.uptime===null?"Collecting observations":n.uptime+"% observed uptime · "+n.observations+" samples"}</p></div><span className={n.state==="online"?"text-emerald-300":"text-amber-300"}>{n.state}</span></div>)}</section>
 <section className="glass rounded-2xl p-5"><h2 className="font-semibold">Recent outage / maintenance observations</h2>{status.incidents.length?status.incidents.map(i=><div className="flex justify-between text-sm border-t border-white/10 mt-2 pt-2" key={i.at}><span>{new Date(i.at).toLocaleString()}</span><span className="capitalize">{i.state}</span></div>):<p className="text-sm text-muted mt-2">No recorded incident observations.</p>}<p className="mt-4 text-xs text-muted">Measurements are sampled every five minutes over up to 30 days. Unobserved periods are not counted. This page is hosted by the panel itself.</p></section></>}
 </main>;
}
