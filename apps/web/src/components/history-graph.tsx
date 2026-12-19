"use client";
type Point={time:number;value?:number|null};
export function HistoryGraph({title,points,unit}:{title:string;points:Point[];unit:string}){
  const valid=points.filter(p=>typeof p.value==="number"&&Number.isFinite(p.value));
  const max=Math.max(1,...valid.map(p=>p.value!));
  return <section className="glass-soft rounded-xl p-4"><h3 className="font-medium">{title}</h3>{!valid.length?<p className="mt-4 text-sm text-muted">No recorded samples for this period.</p>:<><div className="mt-3 flex h-32 items-end gap-px" role="img" aria-label={title+" historical usage"}>{points.map((p,i)=><div key={i} className="min-w-0 flex-1 rounded-t bg-sky-400/70" style={{height:p.value==null?"0%":Math.max(2,p.value/max*100)+"%"}} title={new Date(p.time).toLocaleString()+": "+(p.value==null?"Unavailable":p.value.toFixed(2)+" "+unit)}/>)}</div><div className="mt-2 flex justify-between text-xs text-muted"><span>{new Date(points[0].time).toLocaleString()}</span><span>Peak {max.toFixed(2)} {unit}</span></div></>}</section>;
}
