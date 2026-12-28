"use client";
import { useEffect, useState, type ComponentType } from "react";
import Counter from "./react-bits/Counter";
import { useNimbusMotion } from "./react-bits-navigation";
const RollingCounter=Counter as unknown as ComponentType<Record<string,unknown>>;

export function remainingPlanSeconds(expiresAt: string|undefined, now: number): number|null {
  if(!expiresAt)return null;
  const end=Date.parse(expiresAt);
  return Number.isFinite(end)?Math.max(0,Math.ceil((end-now)/1000)):null;
}

/** Clock-based countdown: recalculate from the actual deadline, never subtract
 * a tick from prior state (which would drift in background tabs). */
export function PlanCountdown({expiresAt,expiryPausedAt}:{expiresAt?:string;expiryPausedAt?:string|null}) {
  const [now,setNow]=useState<number|null>(null);
  const animated=useNimbusMotion();
  useEffect(()=>{
    if(!expiresAt||expiryPausedAt)return;
    const tick=()=>setNow(Date.now());
    tick();
    const timer=window.setInterval(tick,1000);
    document.addEventListener("visibilitychange",tick);
    return()=>{window.clearInterval(timer);document.removeEventListener("visibilitychange",tick);};
  },[expiresAt,expiryPausedAt]);
  if(!expiresAt)return <span className="font-semibold">Unlimited</span>;
  if(!Number.isFinite(Date.parse(expiresAt)))return <span className="text-muted">Expiry unavailable</span>;
  const clock=expiryPausedAt?Date.parse(expiryPausedAt):now;
  if(clock===null||!Number.isFinite(clock))return <span className="text-muted">Checking expiry…</span>;
  const seconds=remainingPlanSeconds(expiresAt,clock)!;
  if(seconds===0)return <span className="font-semibold text-amber-300">Expired</span>;
  const values=[["Days",Math.floor(seconds/86400)],["Hours",Math.floor(seconds%86400/3600)],["Minutes",Math.floor(seconds%3600/60)],["Seconds",seconds%60]] as const;
  return <div className="space-y-2">{expiryPausedAt&&<p role="status" className="text-sm font-medium text-amber-300">Paused · Compute node offline</p>}<div className={"nimbus-plan-counter"+(seconds<=259200?" nimbus-plan-counter-soon":"")} aria-label={values.map(([label,value])=>value+" "+label.toLowerCase()).join(", ")}>
    {values.map(([label,value])=><div key={label} className="nimbus-plan-unit"><div className="nimbus-plan-digits" aria-hidden="true">{animated?<RollingCounter value={value} minDigits={2} format={{useGrouping:false}} direction="down" duration={.35} bounce={.08} stagger={.01} intro={false} motionBlur={false} fade={.08} fontSize={24} fontWeight={700}/>:String(value).padStart(2,"0")}</div><span className="nimbus-plan-label">{label}</span></div>)}
  </div></div>;
}
