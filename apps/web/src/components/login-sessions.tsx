"use client";
import { SlideAction, confirmDeletion } from "@/components/action-confirmation";
import { useEffect,useState } from "react";
import { api,logout } from "@/lib/api";
import { GlassCard } from "@/components/glass";
type Session={_id:string;device:string;createdAt:string;expiresAt:string;current:boolean};
export function LoginSessions(){
 const [rows,setRows]=useState<Session[]>([]),[legacy,setLegacy]=useState(false),[error,setError]=useState(""),[loading,setLoading]=useState(true);
 const load=async()=>{setLoading(true);try{const data=await api.get<{sessions:Session[];legacy:boolean}>("/auth/sessions");setRows(data.sessions);setLegacy(data.legacy);setError("");}catch(e){setError(e instanceof Error?e.message:"Could not load sessions");}finally{setLoading(false);}};
 useEffect(()=>{void load();},[]);
 const revoke=async(row:Session)=>{if(!row.current && !await confirmDeletion("Revoke this session?"))return;try{if(row.current){await logout();window.location.assign("/login");return;}await api.del("/auth/sessions/"+row._id);await load();}catch(e){setError(e instanceof Error?e.message:"Revocation failed");}};
 return <GlassCard className="p-6 space-y-3"><h2 className="font-semibold">Login sessions</h2><p className="text-xs text-muted">New sign-ins are individually revocable. Sessions created before this update are not listed until you sign in again.</p>{legacy&&<p className="text-sm text-amber-300">Sign in again to register this device.</p>}{loading?<p role="status" className="text-sm">Loading sessions…</p>:rows.map(row=><div key={row._id} className="flex flex-wrap justify-between items-center gap-2 border-t border-white/10 pt-3"><div className="max-w-md break-all"><p className="text-sm font-medium">{row.current?"Current device":"Signed-in device"}</p><p className="text-xs text-muted">{row.device}</p><p className="text-xs text-muted">Signed in {new Date(row.createdAt).toLocaleString()} · Expires {new Date(row.expiresAt).toLocaleDateString()}</p></div>{row.current?<SlideAction label="Sign out" onConfirm={()=>revoke(row)} className="min-w-44 text-xs"/>:<button className="btn-danger text-xs" onClick={()=>void revoke(row)}>Revoke</button>}</div>)}{!loading&&!rows.length&&<p className="text-sm text-muted">No tracked sessions.</p>}{error&&<p role="alert" className="text-sm text-red-300">{error}</p>}</GlassCard>;
}
