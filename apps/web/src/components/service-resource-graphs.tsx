"use client";
import { useEffect,useState } from "react";
import { GlassCard } from "@/components/glass";
export function parseDockerBytes(value?:string):number|null {
 const match=value?.trim().match(/^([0-9]+(?:\.[0-9]+)?)\s*(B|kB|KB|MB|GB|TB|KiB|MiB|GiB|TiB)$/);
 if(!match)return null;
 const scales:Record<string,number>={B:1,kB:1e3,KB:1e3,MB:1e6,GB:1e9,TB:1e12,KiB:1024,MiB:1024**2,GiB:1024**3,TiB:1024**4};
 return Number(match[1])*scales[match[2]];
}
type Metrics={cpu?:string;memory?:string;diskBytes?:number}|null;
function percent(v:number|null,limit:number){return v===null||!Number.isFinite(v)||limit<=0?null:Math.max(0,v/limit*100);}
export function ServiceResourceGraphs({metrics,cpu,ram,disk}:{metrics:Metrics;cpu:number;ram:number;disk:number}){
 const [samples,setSamples]=useState<(number|null)[][]>([]);
 const rawCpu=metrics?.cpu&&/^\d+(?:\.\d+)?%$/.test(metrics.cpu)?Number.parseFloat(metrics.cpu):null;
 const ramBytes=parseDockerBytes(metrics?.memory?.split("/")[0]);
 const values=[percent(rawCpu,cpu),percent(ramBytes,ram*1024**2),percent(metrics?.diskBytes??null,disk*1024**3)];
 useEffect(()=>{if(metrics)setSamples(s=>[...s.slice(-29),values]);},[metrics,cpu,ram,disk]);
 const labels=["CPU","RAM","Disk"],details=[`${metrics?.cpu??"—"} / ${cpu}%`,`${metrics?.memory??"—"} (plan: ${ram} MiB)`,`${metrics?.diskBytes===undefined?"—":(metrics.diskBytes/1024**3).toFixed(2)+" GiB"} / ${disk} GiB`];
 return <div className="grid gap-4 sm:grid-cols-3">{labels.map((label,i)=>{const v=values[i];return <GlassCard key={label} className="p-5"><div className="flex items-center justify-between"><h3 className="font-semibold">{label}</h3><span className="tnum text-xl">{v===null?"—":v.toFixed(1)+"%"}</span></div><p className="mt-2 text-xs text-muted">{details[i]}</p><div className="mt-3 h-2 overflow-hidden rounded bg-white/10" role="progressbar" aria-label={label+" plan utilization"} aria-valuemin={0} aria-valuemax={100} aria-valuenow={v===null?undefined:Math.min(v,100)}><div className={`h-full rounded ${v!==null&&v>=90?"bg-red-400":v!==null&&v>=75?"bg-amber-400":"bg-emerald-400"}`} style={{width:(v===null?0:Math.min(v,100))+"%"}}/></div><div className="mt-4 flex h-20 items-end gap-1" aria-label={label+" recent samples"} role="img">{samples.map((s,j)=><div key={j} className="flex-1 rounded-t bg-sky-400/70" style={{height:s[i]===null?"0%":Math.max(1,Math.min(s[i]!,100))+"%"}}/>)}</div><p className="text-xs text-muted">{v===null?"Telemetry unavailable":"Recent live samples"}</p></GlassCard>})}</div>;
}
