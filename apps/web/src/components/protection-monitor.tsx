"use client";
import {useEffect} from "react";
import {usePathname} from "next/navigation";
import {api,redirectForProtection} from "@/lib/api";
export function ProtectionMonitor(){
  const path=usePathname();
  useEffect(()=>{
    if(path==="/security-check")return;
    const check=()=>{void api.get<{enabled:boolean;verified:boolean}>("/protection/status").then(s=>{if(s.enabled&&!s.verified)redirectForProtection();}).catch(()=>{});};
    check();const timer=setInterval(check,15000);window.addEventListener("focus",check);
    return()=>{clearInterval(timer);window.removeEventListener("focus",check);};
  },[path]);return null;
}
