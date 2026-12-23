"use client";
import { useState,useEffect,type ComponentType,type ReactNode,type ButtonHTMLAttributes } from "react";
import Link from "next/link";
import StarBorder from "./react-bits/StarBorder";
import PillNav from "./react-bits/PillNav";

const Star=StarBorder as unknown as ComponentType<Record<string,unknown>>;
const Pill=PillNav as unknown as ComponentType<Record<string,unknown>>;

export function useNimbusMotion(){
  const [enabled,setEnabled]=useState(false);
  useEffect(()=>{
    const media=window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync=()=>setEnabled(!media.matches&&document.documentElement.dataset.animations!=="off");
    sync();
    const observer=new MutationObserver(sync);
    observer.observe(document.documentElement,{attributes:true,attributeFilter:["data-animations"]});
    media.addEventListener("change",sync);
    return()=>{observer.disconnect();media.removeEventListener("change",sync);};
  },[]);
  return enabled;
}
export function SidebarNavLink({href,active,animated,onClick,children}:{href:string;active:boolean;animated:boolean;onClick:()=>void;children:ReactNode}){
  const props={href,"aria-current":active?"page" as const:undefined,className:"nimbus-nav-link",onClick};
  const theme=active&&animated?getComputedStyle(document.documentElement):null;
  return active&&animated?<Star {...props} as={Link} color={theme?.getPropertyValue("--nb-primary").trim()||"#93c5fd"} trailColor={theme?.getPropertyValue("--nb-secondary").trim()||"#a5b4fc"} radius={9} thickness={1.5} duration={3} backgroundColor="transparent" textColor="var(--nb-sidebar-text)" borderColor="var(--nb-border)" glow={.5} hover="brighten">{children}</Star>:<Link {...props}>{children}</Link>;
}
type NavButtonProps=ButtonHTMLAttributes<HTMLButtonElement>&{href?:string;"aria-current"?:string};
function TabButton({href:_href,"aria-current":active,...props}:NavButtonProps){
  return <button {...props} type="button" role="tab" aria-selected={active==="page"}/>;
}
export function ServicePillNavigation({tabs,active,onSelect}:{tabs:readonly string[];active:string;onSelect:(value:string)=>void}){
  const animated=useNimbusMotion();
  if(!animated)return <div role="tablist" aria-label="Service sections" className="nimbus-pill-nav">{tabs.map(tab=><button key={tab} type="button" role="tab" className="nimbus-pill-tab" aria-selected={tab===active} onClick={()=>onSelect(tab)}>{tab}</button>)}</div>;
  return <div className="nimbus-pill-scroll" role="tablist" aria-label="Service sections">
    <Pill items={tabs.map(tab=>({label:tab,href:tab}))} activeHref={active} linkComponent={TabButton} onItemClick={(item:{href:string})=>onSelect(item.href)} layout="joined" collapse="never" hoverEffect="glide" indicator="pill" intro={false} size="sm" ariaLabel="Service navigation" highlightColor="var(--nb-primary)" highlightTextColor="var(--nb-primary-text)" barColor="var(--nb-surface)" textColor="var(--nb-text-muted)" className="nimbus-reactbits-pills"/>
  </div>;
}
