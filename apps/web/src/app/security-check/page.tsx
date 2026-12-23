"use client";
import { useEffect, useState } from "react";
import { Captcha } from "@/components/captcha";
import { api } from "@/lib/api";

function destination(){
  const target=new URLSearchParams(window.location.search).get("next")||"/";
  if(!target.startsWith("/")||target.startsWith("//")||/[\\\r\n]/.test(target))return "/";
  const url=new URL(target,window.location.origin);
  return url.origin===window.location.origin&&url.pathname!=="/security-check"?url.pathname+url.search:"/";
}
export default function SecurityCheck(){
  const [siteKey,setSiteKey]=useState("");const [token,setToken]=useState<string>();const [attempt,setAttempt]=useState(0);
  const [busy,setBusy]=useState(false);const [error,setError]=useState("");
  const load=async()=>{setError("");try{
    const state=await api.get<{enabled:boolean;verified:boolean;siteKey:string}>("/protection/status");
    if(!state.enabled||state.verified){window.location.replace(destination());return;}
    if(!state.siteKey)throw Error("Verification is temporarily unavailable. Contact the panel administrator.");
    setSiteKey(state.siteKey);
  }catch(e){setError(e instanceof Error?e.message:"Could not load verification.");}};
  useEffect(()=>{void load();},[]);
  async function verify(){
    if(!token||busy)return;
    setBusy(true);setError("");
    try{await api.post("/protection/verify",{token});window.location.replace(destination());}
    catch(e){setError(e instanceof Error?e.message:"Verification failed.");setToken(undefined);setAttempt(x=>x+1);}
    finally{setBusy(false);}
  }
  return <main className="fixed inset-0 z-[100] grid min-h-dvh place-items-center overflow-auto bg-[var(--nb-bg)] px-5 text-[var(--nb-text)]">
    <section className="w-full max-w-lg rounded-3xl border border-white/10 bg-[var(--nb-surface-raised)] p-8 shadow-2xl sm:p-12">
      <div className="mb-8 flex items-center gap-3"><img src="/icon.svg" width={40} height={40} alt=""/><span className="text-lg font-semibold tracking-[.2em]">NIMBUS</span></div>
      <div className="mb-5 inline-flex rounded-2xl border border-[var(--nb-border)] bg-[var(--nb-surface)] p-4 text-[var(--nb-primary)]"><svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="M12 3 3 7v5c0 5 4 8 9 10 5-2 9-5 9-10V7l-9-4Z"/><path d="m8 12 3 3 5-6"/></svg></div>
      <h1 className="text-2xl font-semibold">Security verification</h1>
      <p className="mt-3 text-sm leading-relaxed text-muted">Nimbus is protecting the panel from unusual traffic. Complete the browser check to continue.</p>
      <div className="mt-6 rounded-xl border border-white/10 p-4">{siteKey?<Captcha action="under-attack" siteKey={siteKey} attempt={attempt} onToken={setToken}/>:<p role="status" className="text-sm text-muted">Preparing verification…</p>}</div>
      {error&&<p role="alert" className="mt-4 text-sm text-amber-300">{error}</p>}
      <div className="mt-5 flex flex-wrap gap-3"><button className="btn-primary" disabled={!token||busy} onClick={()=>void verify()}>{busy?"Verifying…":"Continue to Nimbus"}</button><button className="btn-ghost" disabled={busy} onClick={()=>{setToken(undefined);setAttempt(a=>a+1);void load();}}>Retry check</button></div>
      <p className="mt-6 text-xs text-muted">Verified by Cloudflare Turnstile. Your account sign-in is still required.</p>
    </section>
  </main>;
}
