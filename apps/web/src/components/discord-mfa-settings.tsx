"use client";
import {useEffect,useState,FormEvent} from "react";
import {api,currentUser,type AuthSession} from "@/lib/api";
import {GlassCard,useToast} from "@/components/glass";
type Status={configured:boolean;enabled:boolean;oauthConfigured:boolean};
export function DiscordMfaSettings(){
  const [status,setStatus]=useState<Status>(),[challenge,setChallenge]=useState(""),[busy,setBusy]=useState(false);
  const {show,node}=useToast();
  const [statusError,setStatusError]=useState(false);
  const loadStatus=()=>{setStatusError(false);return api.get<Status>("/auth/discord-mfa").then(setStatus).catch(()=>setStatusError(true));};
  const [bridge,setBridge]=useState<{configured:boolean;linked:boolean}>(),[linkCode,setLinkCode]=useState<{code:string;expiresAt:string}>();
  const loadBridge=()=>api.get<{configured:boolean;linked:boolean}>("/discord-link").then(setBridge).catch(()=>{});
  useEffect(()=>{void loadBridge();},[]);
  useEffect(()=>{if(!linkCode)return;const timer=setInterval(()=>{if(Date.now()>=Date.parse(linkCode.expiresAt)){setLinkCode(undefined);return;}void loadBridge();},3000);return()=>clearInterval(timer);},[linkCode]);
  useEffect(()=>{if(bridge?.linked)setLinkCode(undefined);},[bridge?.linked]);
  async function generateLink(){setBusy(true);try{const r=await api.post<{code:string;expiresAt:string}>("/discord-link");setBridge(b=>b?{...b,linked:false}:b);setLinkCode(r);}catch(e){show(e instanceof Error?e.message:"Could not create link code","err");}finally{setBusy(false);}}
  async function unlinkBot(){setBusy(true);try{await api.del("/discord-link");setLinkCode(undefined);await loadBridge();show("Discord bot link removed; login 2FA is unchanged.","ok");}catch(e){show(e instanceof Error?e.message:"Unlink failed","err");}finally{setBusy(false);}}
  useEffect(()=>{
    void loadStatus();
    if(location.hash==="#discord-2fa")document.getElementById("discord-2fa")?.scrollIntoView({block:"start"});
    const url=new URL(location.href);
    if(url.searchParams.get("discord_mfa")!=="1")return;
    const code=url.searchParams.get("code"),state=url.searchParams.get("state"),issuer=url.searchParams.get("iss");
    const expected=sessionStorage.getItem("nimbus.discord-oauth-state");sessionStorage.removeItem("nimbus.discord-oauth-state");
    for(const key of ["discord_mfa","code","state","iss","error","error_description"])url.searchParams.delete(key);
    history.replaceState(null,"",url.pathname+url.search+url.hash);
    if(!code||!state||state!==expected||(issuer&&issuer!=="https://discord.com")){show("Discord linking cancelled or expired. Try again.","err");return;}
    setBusy(true);
    void api.post<{challengeId:string}>("/auth/discord-mfa/oauth/complete",{code,state}).then(result=>{setChallenge(result.challengeId);show("Discord account found. Check your DMs to confirm enrollment.","ok");}).catch(e=>show(e instanceof Error?e.message:"Discord linking failed","err")).finally(()=>setBusy(false));
  },[]);
  async function link(){
    setBusy(true);
    try{
      const r=await api.post<{url:string;state:string}>("/auth/discord-mfa/oauth/start");
      const url=new URL(r.url);if(url.origin!=="https://discord.com"||url.pathname!=="/oauth2/authorize")throw new Error("Invalid Discord authorization URL");
      sessionStorage.setItem("nimbus.discord-oauth-state",r.state);location.assign(url.toString());
    }catch(e){show(e instanceof Error?e.message:"Could not link Discord","err");setBusy(false);}
  }
  async function start(e:FormEvent<HTMLFormElement>){
    e.preventDefault();const f=new FormData(e.currentTarget);setBusy(true);
    try{const r=await api.post<{challengeId:string}>("/auth/discord-mfa/setup",{discordId:f.get("discordId")??"",disable:status?.enabled===true});setChallenge(r.challengeId);}
    catch(e){show(e instanceof Error?e.message:"Could not send code","err");}finally{setBusy(false);}
  }
  async function verify(e:FormEvent<HTMLFormElement>){
    e.preventDefault();const f=new FormData(e.currentTarget);setBusy(true);
    try{
      const result=await api.post<AuthSession>("/auth/discord-mfa/confirm",{challengeId:challenge,code:f.get("code")});
      if(!result.token||!result.user){localStorage.removeItem("nimbus.token");localStorage.removeItem("nimbus.user");location.assign("/login");return;}
      localStorage.setItem("nimbus.token",result.token);localStorage.setItem("nimbus.user",JSON.stringify(result.user));setChallenge("");
      setStatus(await api.get<Status>("/auth/discord-mfa"));await loadBridge();show("Discord two-factor settings saved. Other sessions were signed out.","ok");
    }catch(e){show(e instanceof Error?e.message:"Invalid code","err");}finally{setBusy(false);}
  }
  return <section id="discord-2fa" className="scroll-mt-24"><GlassCard className="p-5"><h2 className="font-semibold">Discord two-factor authentication</h2>
    <p className="my-2 text-sm text-muted">{status?.enabled?"Enabled: sign-in requires a code delivered by the configured bot.":status?.configured?"Add a second factor to your account. Sign in again first if your session is older than 10 minutes.":"Discord MFA is not configured by the administrator."}</p>
    {!status?.enabled&&!challenge&&<div className="mb-3 space-y-2"><button className="btn-primary" disabled={busy||!status?.configured||!status?.oauthConfigured} onClick={()=>void link()}>Connect Discord account</button>{statusError?<p className="text-xs text-muted">Could not load Discord settings. <button className="underline" onClick={()=>void loadStatus()}>Retry</button></p>:!status?<p className="text-xs text-muted">Checking Discord configuration…</p>:!status.configured||!status.oauthConfigured?<p className="text-xs text-muted">Automatic linking requires both the Discord MFA bot and OAuth2 credentials in Admin → Settings → Automatic Discord account linking.</p>:null}</div>}
    {status?.configured&&!challenge&&<form onSubmit={start} className="space-y-3">{!status.enabled&&<><p className="text-xs text-muted">{status.oauthConfigured?"Or enter your Discord ID manually.":"Automatic linking is not configured; enter your Discord ID manually."}</p><input className="input" name="discordId" required pattern="[0-9]{17,20}" placeholder="Your Discord user ID"/></>}<button className="btn-ghost" disabled={busy}>{status.enabled?"Send code to disable":"Send enrollment code"}</button></form>}
    {challenge&&<form className="space-y-3" onSubmit={verify}><p className="text-sm text-muted">Enter the 8-digit code sent to Discord. You will remain signed in on this device.</p><input className="input" required name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{8}" placeholder="8-digit DM code"/><button className="btn-primary" disabled={busy}>Confirm</button><button type="button" className="btn-ghost" disabled={busy} onClick={()=>setChallenge("")}>Cancel</button></form>}{bridge?.configured&&currentUser()?.role==="customer"&&<div className="mt-5 space-y-3 border-t border-white/10 pt-4"><h3 className="font-semibold">Discord hosting bot</h3><p className="text-sm text-muted">{bridge.linked?"Linked. Bot commands use your assigned services only. Refresh the link after a fresh 2FA sign-in to authorize time-sensitive actions.":"After completing Discord 2FA, generate a one-time link code and use the bot’s /link command."}</p><div className="flex flex-wrap gap-2"><button className="btn-primary" disabled={busy||!status?.enabled} onClick={()=>void generateLink()}>{bridge.linked?"Refresh bot link":"Generate bot link code"}</button>{(bridge.linked||linkCode)&&<button className="btn-ghost" disabled={busy} onClick={()=>void unlinkBot()}>Unlink bot</button>}</div>{linkCode&&<div className="space-y-2 rounded-xl border border-white/10 p-3"><code className="break-all">/link code:{linkCode.code}</code><button className="btn-ghost" onClick={()=>void navigator.clipboard.writeText("/link code:"+linkCode.code).then(()=>show("Copied","ok")).catch(()=>show("Copy the code manually","err"))}>Copy command</button><p className="text-xs text-muted">Single-use, expires in five minutes. Use only in your own Discord account.</p></div>}</div>}{node}</GlassCard></section>;
}
