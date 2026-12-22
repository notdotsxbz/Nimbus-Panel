"use client";
import { useEffect,useState } from "react";
import { api,currentUser } from "@/lib/api";
import { GlassCard } from "@/components/glass";
export function MaintenanceSettings(){
  const [enabled,setEnabled]=useState<boolean|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [admin,setAdmin]=useState(false);
  useEffect(()=>{setAdmin(["owner","admin"].includes(currentUser()?.role??""));void api.get<{enabled:boolean}>("/maintenance").then(s=>setEnabled(s.enabled)).catch(e=>setError(e.message));},[]);
  if(!admin)return null;
  return <GlassCard className="p-5 space-y-3"><div className="flex items-center justify-between gap-3"><h2 className="font-semibold">Website maintenance</h2><span className={enabled?"text-amber-300":"text-muted"}>{enabled===null?"Checking…":enabled?"Enabled":"Disabled"}</span></div><p className="text-sm text-muted">Block customer sign-ins and authenticated customer requests without stopping game servers. Owners and admins retain access.</p><button className={enabled?"btn-primary":"btn-danger"} disabled={busy||enabled===null} onClick={async()=>{if(!enabled&&!window.confirm("Enable maintenance and temporarily block customer access?"))return;setBusy(true);setError("");try{setEnabled((await api.patch<{enabled:boolean}>("/maintenance",{enabled:!enabled})).enabled);}catch(e){setError(e instanceof Error?e.message:"Update failed");}finally{setBusy(false);}}}>{enabled?"Disable maintenance":"Enable maintenance"}</button>{error&&<p role="alert" className="text-red-300 text-sm">{error}</p>}</GlassCard>;
}
