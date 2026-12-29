"use client";
import { useEffect,useState,type ComponentType } from "react";
import Counter from "@/components/react-bits/Counter";
import {useNimbusMotion} from "@/components/react-bits-navigation";
const RollingCounter=Counter as unknown as ComponentType<Record<string,unknown>>;
import Link from "next/link";
import { api } from "@/lib/api";
type PublicNode={key:string;name?:string;state:string;uptime:number|null;observations:number;agentUptimeSeconds?:number|null;agentUptimeAt?:string|null};
type Status={state:string;maintenance:boolean;checkedAt:string;nodes:PublicNode[];incidents:{at:string;state:string}[]};
function NodeUptime({node,now}:{node:PublicNode;now:number}){
 const animated=useNimbusMotion();
 const age=now-Date.parse(node.agentUptimeAt??"");
 const value=typeof node.agentUptimeSeconds==="number"&&Number.isSafeInteger(node.agentUptimeSeconds)&&node.agentUptimeSeconds>=0&&node.state==="online"&&Number.isFinite(age)&&age>=0&&age<60000?node.agentUptimeSeconds+Math.floor(age/1000):null;
 if(value===null)return <p className="text-xs text-muted mt-2">Node agent uptime unavailable</p>;
 const values=[["Hours",Math.floor(value/3600)],["Minutes",Math.floor(value%3600/60)],["Seconds",value%60]] as const;
 return <div className="mt-3"><p className="text-xs text-muted mb-2">Node agent uptime</p><div className="nimbus-plan-counter" style={{gridTemplateColumns:"repeat(3,minmax(0,1fr))"}} aria-label={values.map(([label,v])=>v+" "+label.toLowerCase()).join(", ")}>{values.map(([label,v])=><div key={label} className="nimbus-plan-unit"><div className="nimbus-plan-digits" aria-hidden="true">{animated?<RollingCounter value={v} minDigits={2} format={{useGrouping:false}} direction="up" duration={.35} bounce={.08} stagger={.01} intro={false} motionBlur={false} fade={.08} fontSize={24} fontWeight={700}/>:String(v).padStart(2,"0")}</div><span className="nimbus-plan-label">{label}</span></div>)}</div></div>;
}
export default function StatusPage(){
 const [status,setStatus]=useState<Status|null>(null),[error,setError]=useState(""),[now,setNow]=useState(Date.now);
 useEffect(()=>{const timer=window.setInterval(()=>setNow(Date.now()),1000);return()=>window.clearInterval(timer);},[]);
 useEffect(()=>{let active=true;let timer:ReturnType<typeof setTimeout>;const poll=async()=>{try{const data=await api.get<Status>("/operations/status");if(active){setStatus(data);setError("");}}catch{if(active)setError("Status data is temporarily unavailable.");}finally{if(active)timer=setTimeout(poll,30000);}};void poll();return()=>{active=false;clearTimeout(timer);};},[]);
 return <main className="mx-auto max-w-3xl space-y-6 px-5 py-16"><header className="flex items-center justify-between"><div><p className="text-sm text-muted">Nimbus infrastructure</p><h1 className="text-3xl font-semibold">Service status</h1></div><Link className="btn-ghost" href="/">Back to panel</Link></header>
 {error?<p role="alert" className="rounded-2xl border border-amber-400/30 p-5 text-amber-300">{error}</p>:!status?<p role="status">Checking infrastructure…</p>:<>
 <div className="glass rounded-2xl p-6"><h2 className={"capitalize text-xl font-semibold "+(status.state==="operational"?"text-emerald-300":"text-amber-300")}>{status.state==="operational"?"All observed nodes operational":status.state}</h2><p className="mt-2 text-sm text-muted">Checked {new Date(status.checkedAt).toLocaleString()}</p></div>
 <section className="glass rounded-2xl p-5"><h2 className="font-semibold">Compute nodes</h2>{!status.nodes.length&&<p className="text-sm text-muted mt-2">No public node observations yet.</p>}{status.nodes.map(n=><div key={n.key} className="border-t border-white/10 mt-3 pt-3"><div className="flex items-center justify-between gap-3"><div><p>{n.name||"Compute "+n.key.toUpperCase()}</p><p className="text-xs text-muted">{n.uptime===null?"Collecting observations":n.uptime+"% observed uptime · "+n.observations+" samples"}</p></div><span className={n.state==="online"?"text-emerald-300":"text-amber-300"}>{n.state}</span></div><NodeUptime node={n} now={now}/></div>)}</section>
 <section className="glass rounded-2xl p-5"><h2 className="font-semibold">Recent outage / maintenance observations</h2>{status.incidents.length?status.incidents.map(i=><div className="flex justify-between text-sm border-t border-white/10 mt-2 pt-2" key={i.at}><span>{new Date(i.at).toLocaleString()}</span><span className="capitalize">{i.state}</span></div>):<p className="text-sm text-muted mt-2">No recorded incident observations.</p>}<p className="mt-4 text-xs text-muted">Measurements are sampled every five minutes over up to 30 days. Unobserved periods are not counted. This page is hosted by the panel itself.</p></section></>}
 </main>;
}
