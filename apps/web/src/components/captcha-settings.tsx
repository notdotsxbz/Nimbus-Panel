"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { GlassCard } from "@/components/glass";
import { Captcha } from "@/components/captcha";

type Status = { enabled: boolean; configured: boolean; siteKey: string; source: string; emergencyDisabled: boolean };

export function CaptchaSettings({ canEdit }: { canEdit: boolean }) {
  const [status,setStatus] = useState<Status|null>(null);
  const [siteKey,setSiteKey] = useState("");
  const [secretKey,setSecretKey] = useState("");
  const [enabled,setEnabled] = useState(false);
  const [preview,setPreview] = useState("");
  const [token,setToken] = useState<string|undefined>();
  const [attempt,setAttempt] = useState(0);
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState("");
  const [error,setError] = useState("");
  const apply = (s: Status) => {
    setStatus(s); setEnabled(s.enabled); setSiteKey(s.siteKey); setSecretKey("");
    setPreview(""); setToken(undefined);
  };
  useEffect(() => {
    let live = true;
    api.get<Status>("/integrations/captcha").then(s=>{if(live)apply(s);}).catch(e=>{if(live)setError(e instanceof Error ? e.message : "Could not load CAPTCHA settings.");});
    return ()=>{live=false;};
  },[]);
  const invalidate = () => { setPreview(""); setToken(undefined); setMessage(""); setError(""); };
  const save = async () => {
    if (!status || !canEdit || busy || (enabled && !token)) return;
    if (!enabled && status.enabled && !window.confirm("Disable CAPTCHA for all login and registration forms?")) return;
    setBusy(true); setMessage(""); setError("");
    try {
      const result=await api.post<Status>("/integrations/captcha",{enabled,siteKey:siteKey.trim(),secretKey:secretKey.trim(),testToken:token});
      apply(result);
      setMessage(result.enabled ? "CAPTCHA enabled. Login and registration are now protected." : "CAPTCHA disabled. Settings saved.");
    } catch(e) {
      setError(e instanceof Error ? e.message : "Could not save CAPTCHA settings.");
      setToken(undefined); setAttempt(n=>n+1);
    } finally { setBusy(false); }
  };
  return <GlassCard className="p-6 space-y-4">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div><h2 className="font-semibold">CAPTCHA protection</h2><p className="mt-1 text-sm text-muted">Cloudflare Turnstile for login and registration.</p></div>
      {status&&<span className={`rounded-full px-3 py-1 text-xs ${status.enabled?"bg-emerald-500/10 text-emerald-300":"bg-white/10 text-muted"}`}>{status.enabled?"Enabled":"Disabled"}</span>}
    </div>
    {status&&<p className="text-xs text-muted">{status.configured?"Keys configured":"Keys not configured"}{status.source==="environment"?" · Using existing VPS environment keys until saved here":""}. Secret keys are encrypted and never returned to the browser.</p>}
    {status?.emergencyDisabled&&<p role="alert" className="text-sm text-amber-300">The VPS emergency-disable flag is active. Remove it from the API environment before enabling CAPTCHA.</p>}
    {canEdit&&status&&<form className="space-y-4" onSubmit={event=>{event.preventDefault();void save();}}>
      <label className="label">Turnstile site key<input className="input w-full" autoComplete="off" value={siteKey} onChange={e=>{setSiteKey(e.target.value);invalidate();}} disabled={busy}/></label>
      <label className="label">Turnstile secret key<input className="input w-full" type="password" autoComplete="new-password" placeholder={status.configured?"Leave blank to keep existing secret":"Enter secret key"} value={secretKey} onChange={e=>{setSecretKey(e.target.value);invalidate();}} disabled={busy}/></label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={enabled} disabled={busy||status.emergencyDisabled} onChange={e=>{setEnabled(e.target.checked);invalidate();}}/> Enable CAPTCHA on login and registration</label>
      {enabled&&<div className="space-y-2 rounded-xl border border-white/10 p-3">
        <p className="text-sm text-muted">Test the widget on this domain before enabling it to avoid locking users out.</p>
        <button type="button" className="btn-ghost" disabled={busy||!siteKey.trim()||(!status.configured&&!secretKey.trim())} onClick={()=>{setToken(undefined);setPreview(siteKey.trim());setAttempt(n=>n+1);}}>Test CAPTCHA</button>
        {preview&&<Captcha action="captcha-settings" siteKey={preview} attempt={attempt} onToken={setToken}/>}
      </div>}
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className="btn-primary" disabled={busy||(enabled&&!token)}>{busy?"Saving…":enabled?"Verify & enable":"Save settings"}</button>
        <a href="https://dash.cloudflare.com/" target="_blank" rel="noreferrer" className="text-xs text-sky-300 underline">Get Turnstile keys</a>
      </div>
    </form>}
    {!canEdit&&status&&<p className="text-xs text-muted">Only the panel owner can change these settings.</p>}
    {error&&<p role="alert" className="text-sm text-red-400">{error}</p>}
    {message&&<p role="status" className="text-sm text-emerald-300">{message}</p>}
  </GlassCard>;
}
