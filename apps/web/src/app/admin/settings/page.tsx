"use client";

import { confirmDeletion } from "@/components/action-confirmation";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, currentUser } from "@/lib/api";
import { GlassCard, Modal, useToast } from "@/components/glass";
import { CaptchaSettings } from "@/components/captcha-settings";
import { ProtectionSettings } from "@/components/protection-settings";
import { MaintenanceSettings } from "@/components/maintenance-settings";

type FirebaseStatus = { connected: boolean; projectId: string | null; webConfigured?: boolean; connectedAt: string | null };
type MinecraftDnsStatus = {configured:boolean;domain:string|null;zoneId:string|null;legacy:{domain:string;zoneId:string}[];customAddresses:number;managedAllocations:number};
type ConnectionStatus = { connected: boolean; zoneId?: string | null; connectedAt: string | null; reconnectRequired?: boolean };
type DiscordBridgeStatus = { configured: boolean; source: "admin-settings" | "environment" | "none"; connectedAt: string | null };

export default function AdminSettings() {
  const router = useRouter();
  const [discordOwner,setDiscordOwner] = useState(false);
  const [discord,setDiscord] = useState<{connected:boolean;botId?:string|null}>({connected:false});
  const [discordToken,setDiscordToken] = useState("");
  const [discordBridge,setDiscordBridge] = useState<DiscordBridgeStatus>({configured:false,source:"none",connectedAt:null});
  const [discordBridgeToken,setDiscordBridgeToken] = useState("");
  const [discordOAuth,setDiscordOAuth]=useState<{configured:boolean;clientId:string;redirectUri:string}>();
  const [discordOAuthId,setDiscordOAuthId]=useState("");const [discordOAuthSecret,setDiscordOAuthSecret]=useState("");
  useEffect(()=>{void api.get<{configured:boolean;clientId:string;redirectUri:string}>("/integrations/discord-oauth").then(r=>{setDiscordOAuth(r);setDiscordOAuthId(r.clientId);}).catch(()=>{});},[]);
  const [modrinthToken,setModrinthToken] = useState("");
  const [modrinthConfigured,setModrinthConfigured] = useState(false);
  const [firebase, setFirebase] = useState<FirebaseStatus>({ connected: false, projectId: null, webConfigured: false, connectedAt: null });
  const [cloudflare, setCloudflare] = useState<ConnectionStatus>({ connected: false, connectedAt: null });
  const [drive, setDrive] = useState<ConnectionStatus>({ connected: false, connectedAt: null });
  const [backgroundImageData, setBackgroundImageData] = useState("");
  const [backgroundAnimationUrl, setBackgroundAnimationUrl] = useState("");
  const [firebaseJson, setFirebaseJson] = useState("");
  const [firebaseWeb, setFirebaseWeb] = useState({ apiKey: "", authDomain: "", projectId: "", appId: "", storageBucket: "", messagingSenderId: "", googleClientId: "" });
  const [cfToken, setCfToken] = useState("");
  const [cfZone, setCfZone] = useState("");
  const [minecraftDns, setMinecraftDns] = useState<MinecraftDnsStatus>({configured:false,domain:null,zoneId:null,legacy:[],customAddresses:0,managedAllocations:0});
  const [minecraftDnsForm, setMinecraftDnsForm] = useState({ domain:"", zoneId:"", apiToken:"" });
  const [legacyDnsChoice,setLegacyDnsChoice] = useState("");
  const [legacyDnsToken,setLegacyDnsToken] = useState("");
  const [dnsValidation,setDnsValidation] = useState(false);
  const dnsChanging = minecraftDns.configured && (minecraftDnsForm.domain.trim().toLowerCase().replace(/\.$/,"")!==minecraftDns.domain || minecraftDnsForm.zoneId.trim().toLowerCase()!==minecraftDns.zoneId);
  const dnsReady = !!(minecraftDnsForm.domain && minecraftDnsForm.zoneId && minecraftDnsForm.apiToken);
  const [googleClientId, setGoogleClientId] = useState("");
  const [googleClientSecret, setGoogleClientSecret] = useState("");
  const [firebaseOpen, setFirebaseOpen] = useState(false);
  const [cloudflareOpen, setCloudflareOpen] = useState(false);
  const [driveOpen, setDriveOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const { show, node } = useToast();

  const load = async () => {
    const results = await Promise.allSettled([
      api.get<FirebaseStatus>("/integrations/firebase"),
      api.get<ConnectionStatus>("/integrations/cloudflare"),
      api.get<ConnectionStatus>("/integrations/google-drive"),
      api.get<{ backgroundImageData?: string }>("/appearance/settings"),
      api.get<{connected:boolean;botId?:string|null}>("/integrations/discord-mfa"),
    ]);
    if (results[0].status === "fulfilled") setFirebase(results[0].value);
    if (results[1].status === "fulfilled") setCloudflare(results[1].value);
    if (results[2].status === "fulfilled") setDrive(results[2].value);
    if (results[4].status === "fulfilled") setDiscord(results[4].value);
    if (results[3].status === "fulfilled") {
      const background = results[3].value.backgroundImageData ?? "";
      if (/^https:\/\//i.test(background)) {
        setBackgroundAnimationUrl(background);
        setBackgroundImageData("");
      } else {
        setBackgroundImageData(background);
        setBackgroundAnimationUrl("");
      }
    }
  };

  useEffect(() => { setDiscordOwner(currentUser()?.role === "owner"); if(currentUser()?.role === "owner") void api.get<DiscordBridgeStatus>("/integrations/discord-bridge").then(setDiscordBridge).catch(()=>{}); void load(); void api.get<{configured:boolean}>("/integrations/modrinth").then(s=>setModrinthConfigured(s.configured)).catch(()=>{}); void api.get<MinecraftDnsStatus>("/integrations/minecraft-dns").then(s=>{setMinecraftDns(s);setMinecraftDnsForm(f=>({...f,domain:s.domain??"",zoneId:s.zoneId??""}));}).catch(()=>{}); }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const code = params.get("code");
    const state = params.get("state");
    if (!code || !state) return;
    setBusy(true);
    api.post("/integrations/google-drive/exchange", { code, state })
      .then(() => { show("Google Drive connected. Backups can now be sent to Drive.", "ok"); void load(); })
      .catch((error) => show(error instanceof Error ? error.message : "Google Drive connection failed", "err"))
      .finally(() => { setBusy(false); router.replace("/admin/settings"); });
  }, [router]);

  const connectFirebase = async () => {
    setBusy(true);
    try {
      const webConfig = { ...firebaseWeb, storageBucket: firebaseWeb.storageBucket || undefined, messagingSenderId: firebaseWeb.messagingSenderId || undefined };
      const result = await api.post<FirebaseStatus & { connected: boolean }>("/integrations/firebase", { serviceAccountJson: firebaseJson, webConfig });
      setFirebase({ connected: result.connected, projectId: result.projectId, webConfigured: true, connectedAt: new Date().toISOString() });
      setFirebaseJson(""); setFirebaseOpen(false); show("Firebase Authentication connected", "ok");
    } catch (error) { show(error instanceof Error ? error.message : "Firebase connection failed", "err"); }
    finally { setBusy(false); }
  };

  const disconnectFirebase = async () => {
    if (!await confirmDeletion("Disconnect Firebase Authentication? Panel sign-in and Firebase user management will stop working.")) return;
    setBusy(true);
    try { await api.del("/integrations/firebase"); setFirebase({ connected: false, projectId: null, webConfigured: false, connectedAt: null }); show("Firebase disconnected", "ok"); }
    catch (error) { show(error instanceof Error ? error.message : "Disconnect failed", "err"); }
    finally { setBusy(false); }
  };

  const connectCloudflare = async () => {
    setBusy(true);
    try {
      const result = await api.post<{ connected: boolean; zoneId: string }>("/integrations/cloudflare", { apiToken: cfToken, zoneId: cfZone });
      setCloudflare({ connected: result.connected, zoneId: result.zoneId, connectedAt: new Date().toISOString() });
      setCfToken(""); setCloudflareOpen(false); show("Cloudflare connected", "ok");
    } catch (error) { show(error instanceof Error ? error.message : "Cloudflare connection failed", "err"); }
    finally { setBusy(false); }
  };

  const disconnectCloudflare = async () => {
    if (!await confirmDeletion("Disconnect Cloudflare from Nimbus?")) return;
    setBusy(true);
    try { await api.del("/integrations/cloudflare"); setCloudflare({ connected: false, connectedAt: null }); show("Cloudflare disconnected", "ok"); }
    catch (error) { show(error instanceof Error ? error.message : "Disconnect failed", "err"); }
    finally { setBusy(false); }
  };

  const connectDrive = async () => {
    setBusy(true);
    try {
      const result = await api.post<{ url: string }>("/integrations/google-drive/connect", { clientId: googleClientId, clientSecret: googleClientSecret });
      window.location.href = result.url;
    } catch (error) { show(error instanceof Error ? error.message : "Could not start Google connection", "err"); setBusy(false); }
  };

  const disconnectDrive = async () => {
    if (!await confirmDeletion("Disconnect Google Drive? New Drive backups will no longer upload.")) return;
    setBusy(true);
    try { await api.del("/integrations/google-drive"); setDrive({ connected: false, connectedAt: null }); show("Google Drive disconnected", "ok"); }
    catch (error) { show(error instanceof Error ? error.message : "Disconnect failed", "err"); }
    finally { setBusy(false); }
  };

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold">Settings</h1>
        <p className="mt-1 text-sm text-muted">Connect the services used by your Nimbus installation.</p>
      </header>
      <GlassCard className="flex flex-wrap items-center justify-between gap-3 p-5"><div><h2 className="font-semibold">Customer experience</h2><p className="text-sm text-muted">Terms, links, login artwork and free AI assistant.</p></div><Link href="/admin/portal" className="btn-ghost">Manage customer experience →</Link></GlassCard>
      <MaintenanceSettings />
      <ProtectionSettings />
      <CaptchaSettings canEdit={discordOwner} />
      <div className="grid gap-4 md:grid-cols-2">
        {discordOwner&&<GlassCard className="p-6"><h2 className="font-semibold">Minecraft software choices</h2>
          <p className="mt-2 text-sm text-muted">Verified built-in Minecraft adapters are automatically available to customers while enabled. Customers can verify exact versions on demand without manually publishing them. Disabled adapters remain unavailable.</p>
          <button className="btn-primary mt-3" disabled={busy} onClick={async()=>{if(!confirm("Enable official Minecraft software choices for all customers?"))return;setBusy(true);try{const r=await api.post<{matched:number}>("/software/minecraft/enable-official-choices");show(`Enabled customer choices for ${r.matched} configured adapters`,"ok");}catch(e){show(e instanceof Error?e.message:"Could not enable choices","err");}finally{setBusy(false);}}}>Enable official choices</button>
        </GlassCard>}

        <GlassCard className="p-6">
          <h2 className="font-semibold">Modrinth plugins</h2>
          <p className="mt-2 text-sm text-muted">{modrinthConfigured ? "Private API token configured." : "Public API mode (no token required)."} The optional token is encrypted and never exposed to customers.</p>
          {discordOwner && <form className="mt-3 space-y-3" onSubmit={async e=>{e.preventDefault();if(!modrinthToken && !await confirmDeletion("Remove the configured Modrinth API token?"))return;setBusy(true);try{const s=await api.post<{configured:boolean}>("/integrations/modrinth",{token:modrinthToken});setModrinthConfigured(s.configured);setModrinthToken("");show("Modrinth settings saved","ok");}catch(error){show(error instanceof Error?error.message:"Modrinth setup failed","err");}finally{setBusy(false);}}}>
           <label className="label">Optional API token<input className="input w-full" type="password" autoComplete="new-password" value={modrinthToken} onChange={e=>setModrinthToken(e.target.value)}/></label>
           <button className="btn-primary" disabled={busy||(!modrinthToken&&!modrinthConfigured)}>{modrinthToken ? "Validate & save" : "Remove token"}</button>
          </form>}
        </GlassCard>
        <GlassCard className="p-6">
          <h2 className="font-semibold">Discord two-factor authentication</h2>
          <p className="mt-2 text-sm text-muted">{discord.connected ? "Bot configured" : "Setup required"}{discord.botId ? " · Bot ID: "+discord.botId : ""}. Use a bot that can send enrolled users direct messages. Only the owner can save its token.</p>
          {discordOwner && <form className="mt-3 space-y-3" onSubmit={async e=>{e.preventDefault();setBusy(true);try{setDiscord(await api.post<{connected:boolean;botId?:string|null}>("/integrations/discord-mfa",{botToken:discordToken.trim()}));setDiscordToken("");show("Discord bot verified and saved","ok");}catch(error){show(error instanceof Error?error.message:"Discord setup failed","err");}finally{setBusy(false);}}}>
            <label className="label">Bot token<input className="input w-full" type="password" autoComplete="new-password" required value={discordToken} onChange={e=>setDiscordToken(e.target.value)}/></label>
            <button className="btn-primary" disabled={busy||!discordToken.trim()}>Validate &amp; save bot</button>
          </form>}
          {discordOwner&&<div className="mt-5 space-y-3 border-t border-white/10 pt-4">
            <div><h3 className="font-semibold">Discord hosting bot bridge</h3>
              <p className="mt-1 text-sm text-muted">{discordBridge.configured ? (discordBridge.source==="admin-settings" ? "Bridge secret is saved securely in Nimbus settings." : "A bridge secret is loaded from the server environment.") : "Not configured. Add the shared secret used by the Discord hosting bot."} The secret is encrypted at rest and never displayed after saving.</p>
              <p className="mt-1 text-xs text-muted">Paste the bot's <code>PANEL_BRIDGE_TOKEN</code> value here. Do not paste the Discord bot token (<code>DC_TOKEN</code>).</p>
            </div>
            <form className="space-y-3" onSubmit={async e=>{e.preventDefault();setBusy(true);try{const result=await api.post<DiscordBridgeStatus>("/integrations/discord-bridge",{token:discordBridgeToken.trim()});setDiscordBridge(result);setDiscordBridgeToken("");show("Discord hosting bot bridge secret saved securely","ok");}catch(error){show(error instanceof Error?error.message:"Could not save bridge secret","err");}finally{setBusy(false);}}}>
              <label className="label">Shared bridge secret<input className="input w-full" type="password" autoComplete="new-password" minLength={32} maxLength={256} required value={discordBridgeToken} onChange={e=>setDiscordBridgeToken(e.target.value)}/></label>
              <button className="btn-primary" disabled={busy||discordBridgeToken.trim().length<32}>Save bridge secret</button>
            </form>
          </div>}
          <div className="mt-5 space-y-3 border-t border-white/10 pt-4"><h3 className="font-semibold">Automatic Discord account linking</h3><p className="text-sm text-muted">{discordOAuth?.configured?"OAuth2 credentials saved.":"Configure Discord OAuth2 to let users authorize their account instead of entering its ID."}</p>
            {discordOAuth?.redirectUri&&<div><label className="label">Discord OAuth2 redirect URL</label><input className="input w-full" readOnly value={discordOAuth.redirectUri}/></div>}
            {discordOwner&&<form className="space-y-3" onSubmit={async e=>{e.preventDefault();setBusy(true);try{const r=await api.post<{configured:boolean;clientId:string;redirectUri:string}>("/integrations/discord-oauth",{clientId:discordOAuthId.trim(),clientSecret:discordOAuthSecret.trim()});setDiscordOAuth(r);setDiscordOAuthSecret("");show("OAuth credentials saved. Test account linking.","ok");}catch(error){show(error instanceof Error?error.message:"OAuth settings failed","err");}finally{setBusy(false);}}}>
              <label className="label">Application ID<input className="input w-full" required pattern="[0-9]{17,20}" value={discordOAuthId} onChange={e=>setDiscordOAuthId(e.target.value)}/></label>
              <label className="label">OAuth2 client secret<input className="input w-full" type="password" autoComplete="new-password" required value={discordOAuthSecret} onChange={e=>setDiscordOAuthSecret(e.target.value)}/></label>
              <button className="btn-primary" disabled={busy||!discordOAuthId||!discordOAuthSecret}>Save OAuth2 credentials</button>
            </form>}
          </div>
        </GlassCard>
        <GlassCard className="p-6">
          <div className="flex items-center justify-between gap-3">
            <h2 className="font-semibold">Firebase Authentication</h2>
            <span className={`rounded-full px-2.5 py-1 text-xs ${firebase.connected && firebase.webConfigured ? "bg-emerald-500/10 text-emerald-400" : "bg-white/10 text-muted"}`}>
              {firebase.connected && firebase.webConfigured ? "Connected for all owners" : "Setup required"}
            </span>
          </div>
          <p className="mt-2 text-sm text-muted">Shared Firebase Authentication for every owner account on this Nimbus installation. One owner connects it once; all other owners can see the same connection status and use the same project. Customer registration and Google sign-in use this shared project.</p>
          {firebase.projectId ? <p className="mt-3 text-xs text-muted">Project: <span className="font-mono">{firebase.projectId}</span></p> : null}
          <div className="mt-4 flex flex-wrap gap-2">
            <button className="btn-primary" onClick={() => setFirebaseOpen(true)}>{firebase.connected ? "Update Firebase" : "Connect Firebase"}</button>
            {firebase.connected ? <button className="btn-ghost" disabled={busy} onClick={() => void disconnectFirebase()}>Disconnect</button> : null}
          </div>
        </GlassCard>

        <GlassCard className="p-6">
          <div className="flex items-center justify-between gap-3">
            <h2 className="font-semibold">Cloudflare</h2>
            <span className={`rounded-full px-2.5 py-1 text-xs ${cloudflare.connected ? "bg-emerald-500/10 text-emerald-400" : "bg-white/10 text-muted"}`}>{cloudflare.connected ? "Connected" : "Not connected"}</span>
          </div>
          <p className="mt-2 text-sm text-muted">Connect a scoped Cloudflare API token and Zone ID. Nimbus uses it for DNS record operations; the token is encrypted on the server.</p>
          {cloudflare.zoneId ? <p className="mt-3 text-xs text-muted">Zone: <span className="font-mono">{cloudflare.zoneId}</span></p> : null}
          <div className="mt-4 flex gap-2">
            <button className="btn-primary" onClick={() => setCloudflareOpen(true)}>{cloudflare.connected ? "Update Cloudflare" : "Connect Cloudflare"}</button>
            {cloudflare.connected ? <button className="btn-ghost" disabled={busy} onClick={() => void disconnectCloudflare()}>Disconnect</button> : null}
          </div>
        </GlassCard>

        <GlassCard className="p-6">
          <div className="flex items-center justify-between gap-3">
            <h2 className="font-semibold">Minecraft custom addresses</h2>
            <span className="text-xs text-muted">{minecraftDns.configured ? `Configured · .${minecraftDns.domain}` : "Not configured"}</span>
          </div>
          <p className="mt-2 text-sm text-muted">Choose a domain you manage. Customers can create two custom addresses across all their servers. This DNS connection is separate from the website Cloudflare integration.</p>
          {discordOwner && <div className="mt-4 space-y-4">
            <form className="space-y-3" onSubmit={async e=>{
              e.preventDefault();
              if(dnsChanging && !window.confirm("Switch the suffix for NEW addresses? Existing addresses and port pools will remain on their original domain and will continue to be managed. Keep ownership of the old domain and its token."))return;
              setBusy(true);
              try {
                const result = await api.post<MinecraftDnsStatus>("/integrations/minecraft-dns",{...minecraftDnsForm,preserveExisting:dnsChanging});
                setMinecraftDns(result);setMinecraftDnsForm({domain:result.domain??"",zoneId:result.zoneId??"",apiToken:""});setDnsValidation(false);show("Minecraft DNS configured","ok");
              } catch(error) {show(error instanceof Error?error.message:"Minecraft DNS configuration failed","err");} finally {setBusy(false);}
            }}>
              <label className="label">Address suffix</label>
              <input className="input w-full" required placeholder="play.cyou" value={minecraftDnsForm.domain} onChange={e=>{setDnsValidation(false);setMinecraftDnsForm(f=>({...f,domain:e.target.value}));}} />
              <label className="label">Cloudflare Zone ID</label>
              <input className="input w-full" required value={minecraftDnsForm.zoneId} onChange={e=>{setDnsValidation(false);setMinecraftDnsForm(f=>({...f,zoneId:e.target.value}));}} />
              <label className="label">Cloudflare scoped DNS API token</label>
              <input className="input w-full" type="password" autoComplete="off" required value={minecraftDnsForm.apiToken} onChange={e=>{setDnsValidation(false);setMinecraftDnsForm(f=>({...f,apiToken:e.target.value}));}} />
              <p className="text-xs text-muted">Validation creates and removes a unique temporary TXT record to confirm DNS write access. The new settings are validated again before saving.</p>
              {dnsChanging && <p className="rounded-lg border border-amber-300/20 p-3 text-xs text-amber-200">Staged migration: new customer addresses use the new suffix. Existing addresses and allocations continue using their original domain. Do not remove old zones or revoke old tokens while they are in use.</p>}
              <div className="flex flex-wrap gap-2">
                <button type="button" className="btn-ghost" disabled={busy||!dnsReady} onClick={async()=>{setBusy(true);setDnsValidation(false);try{await api.post("/integrations/minecraft-dns/validate",minecraftDnsForm);setDnsValidation(true);show("DNS read and write verified","ok");}catch(error){show(error instanceof Error?error.message:"DNS validation failed","err");}finally{setBusy(false);}}}>Validate credentials</button>
                <button className="btn-primary" disabled={busy||!dnsReady}>{dnsChanging?"Switch domain safely":minecraftDns.configured?"Rotate DNS token":"Validate & configure"}</button>
              </div>
              {dnsValidation && <p className="text-sm text-emerald-400" role="status">DNS read and write permissions verified. Settings are not saved until you submit.</p>}
            </form>
            {!!minecraftDns.legacy?.length && <div className="space-y-3 border-t border-white/10 pt-4">
              <h3 className="font-medium">Previous DNS zones</h3>
              <p className="text-xs text-muted">Old addresses stay managed with their original credentials. Rotate an expiring token without changing the current suffix.</p>
              <select className="input w-full" value={legacyDnsChoice} onChange={e=>{setLegacyDnsChoice(e.target.value);setLegacyDnsToken("");}}>
                <option value="">Select previous DNS configuration</option>
                {minecraftDns.legacy.map(c=><option key={c.domain+"|"+c.zoneId} value={c.domain+"|"+c.zoneId}>{c.domain} · {c.zoneId}</option>)}
              </select>
              <input type="password" autoComplete="off" className="input w-full" placeholder="New scoped API token" value={legacyDnsToken} onChange={e=>setLegacyDnsToken(e.target.value)}/>
              <button className="btn-ghost" disabled={busy||!legacyDnsChoice||!legacyDnsToken} onClick={async()=>{setBusy(true);try{const [domain,zoneId]=legacyDnsChoice.split("|");setMinecraftDns(await api.post<MinecraftDnsStatus>("/integrations/minecraft-dns/legacy-token",{domain,zoneId,apiToken:legacyDnsToken}));setLegacyDnsToken("");show("Previous DNS token rotated","ok");}catch(error){show(error instanceof Error?error.message:"Token rotation failed","err");}finally{setBusy(false);}}}>Rotate previous token</button>
            </div>}
            {minecraftDns.configured && <div className="space-y-2 border-t border-white/10 pt-4">
              <p className="text-xs text-muted">{minecraftDns.customAddresses??0} custom addresses · {minecraftDns.managedAllocations??0} managed allocations</p>
              <button className="btn-danger" disabled={busy||!!minecraftDns.customAddresses||!!minecraftDns.managedAllocations} onClick={async()=>{if(!await confirmDeletion("Reset the active Minecraft DNS configuration? Existing Cloudflare records will not be deleted."))return;setBusy(true);try{setMinecraftDns(await api.del<MinecraftDnsStatus>("/integrations/minecraft-dns"));setMinecraftDnsForm({domain:"",zoneId:"",apiToken:""});setDnsValidation(false);show("Active DNS configuration reset","ok");}catch(error){show(error instanceof Error?error.message:"Reset failed","err");}finally{setBusy(false);}}}>Reset DNS configuration</button>
              <p className="text-xs text-muted">Reset is available only when no custom addresses or managed port allocations remain. Prior credentials are archived securely for cleanup; DNS records are not deleted.</p>
            </div>}
          </div>}
        </GlassCard>

        <GlassCard className="p-6">
          <div className="flex items-center justify-between gap-3">
            <h2 className="font-semibold">Google Drive Backups</h2>
            <span className={`rounded-full px-2.5 py-1 text-xs ${drive.connected ? "bg-emerald-500/10 text-emerald-400" : "bg-white/10 text-muted"}`}>{drive.connected ? "Connected for all owners" : drive.reconnectRequired ? "Reconnect required" : "Not connected"}</span>
          </div>
          <p className="mt-2 text-sm text-muted">One shared Google Drive connection is used by backups for every owner account. Nimbus verifies backup checksums before upload.</p>
          {drive.reconnectRequired ? <p className="mt-2 text-sm text-amber-400">The saved Google authorization could not be refreshed. Reconnect Google Drive.</p> : null}
          <div className="mt-4 flex gap-2">
            <button className="btn-primary" onClick={() => setDriveOpen(true)}>{drive.connected ? "Reconnect Google Drive" : "Connect Google Drive"}</button>
            {drive.connected ? <button className="btn-ghost" disabled={busy} onClick={() => void disconnectDrive()}>Disconnect</button> : null}
          </div>
        </GlassCard>

        <GlassCard className="p-6 md:col-span-2">
          <h2 className="font-semibold">Panel background image</h2>
          <p className="mt-2 text-sm text-muted">Upload a PNG, JPEG, WebP or GIF image up to 1 MB. It will appear softly blurred behind the panel for every user. Leave empty and save to remove it.</p>
          <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center">
            <input className="input min-w-0 flex-1" type="file" accept="image/png,image/jpeg,image/webp,image/gif" disabled={busy} onChange={e => {
              const file = e.target.files?.[0];
              if (!file) return;
              if (file.size > 1_000_000) { show("Choose an image smaller than 1 MB", "err"); e.target.value = ""; return; }
              const reader = new FileReader();
              reader.onload = () => setBackgroundImageData(typeof reader.result === "string" ? reader.result : "");
              reader.onerror = () => show("Could not read that image file", "err");
              reader.readAsDataURL(file);
            }} />
            <button className="btn-primary" disabled={busy || !backgroundImageData} onClick={async () => { setBusy(true); try { await api.patch("/appearance/settings", { backgroundImageData }); setBackgroundAnimationUrl(""); show("Background image saved for all users", "ok"); } catch (error) { show(error instanceof Error ? error.message : "Could not save background image", "err"); } finally { setBusy(false); } }}>Save image</button>
            <button className="btn-ghost" disabled={busy || !backgroundImageData} onClick={async () => { if(!await confirmDeletion("Remove the current background image?"))return; setBusy(true); try { await api.patch("/appearance/settings", { backgroundImageData: "" }); setBackgroundImageData(""); show("Background image removed", "ok"); } catch (error) { show(error instanceof Error ? error.message : "Could not remove image", "err"); } finally { setBusy(false); } }}>Remove</button>
          </div>
          {backgroundImageData ? <img src={backgroundImageData} alt="Selected panel background preview" className="mt-4 max-h-40 max-w-xs rounded-xl object-cover" /> : null}
        </GlassCard>
        <GlassCard className="p-6 md:col-span-2">
          <h2 className="font-semibold">Panel background animation</h2>
          <p className="mt-2 text-sm text-muted">Add a direct HTTPS link to an MP4, WebM, OGG video or GIF. It plays quietly behind the panel for all users. Saving an animation replaces the background image, and saving an image replaces the animation.</p>
          <div className="mt-4 flex flex-col gap-3 sm:flex-row">
            <input
              className="input min-w-0 flex-1"
              type="url"
              inputMode="url"
              autoComplete="url"
              placeholder="https://cdn.example.com/nimbus-background.mp4"
              value={backgroundAnimationUrl}
              disabled={busy}
              onChange={event => setBackgroundAnimationUrl(event.target.value)}
            />
            <button className="btn-primary" disabled={busy || !backgroundAnimationUrl.trim()} onClick={async () => {
              setBusy(true);
              try {
                await api.patch("/appearance/settings", { backgroundImageData: backgroundAnimationUrl.trim() });
                setBackgroundImageData("");
                show("Background animation saved for all users", "ok");
              } catch (error) {
                show(error instanceof Error ? error.message : "Could not save background animation", "err");
              } finally {
                setBusy(false);
              }
            }}>Save animation</button>
            <button className="btn-ghost" disabled={busy || !backgroundAnimationUrl} onClick={async () => {
              if(!await confirmDeletion("Remove the current background animation?"))return;
              setBusy(true);
              try {
                await api.patch("/appearance/settings", { backgroundImageData: "" });
                setBackgroundAnimationUrl("");
                show("Background animation removed", "ok");
              } catch (error) {
                show(error instanceof Error ? error.message : "Could not remove background animation", "err");
              } finally {
                setBusy(false);
              }
            }}>Remove</button>
          </div>
          <p className="mt-2 text-xs text-muted">Use a direct media-file URL, not a YouTube or webpage link. The browser must be able to load the media from its host.</p>
          {backgroundAnimationUrl ? <p className="mt-3 break-all text-xs text-muted">Current animation: {backgroundAnimationUrl}</p> : null}
        </GlassCard>
      </div>

      <Modal open={firebaseOpen} title="Connect Firebase Authentication" onClose={() => !busy && setFirebaseOpen(false)} footer={<div className="flex justify-end gap-2"><button className="btn-ghost" disabled={busy} onClick={() => setFirebaseOpen(false)}>Cancel</button><button className="btn-primary" disabled={busy || !firebaseJson.trim() || !firebaseWeb.apiKey || !firebaseWeb.authDomain || !firebaseWeb.projectId || !firebaseWeb.appId} onClick={() => void connectFirebase()}>{busy ? "Connecting…" : "Validate & connect"}</button></div>}>
        <div className="space-y-3">
          <p className="text-sm text-muted">Paste the Firebase Admin service-account JSON and the Firebase Web App configuration from the same project. Enable Email/Password under Firebase Authentication → Sign-in method.</p>
          <label className="label">Firebase Web App API key</label><input className="input w-full" value={firebaseWeb.apiKey} onChange={e => setFirebaseWeb(v => ({ ...v, apiKey: e.target.value }))} />
          <label className="label">Auth domain</label><input className="input w-full" placeholder="your-project.firebaseapp.com" value={firebaseWeb.authDomain} onChange={e => setFirebaseWeb(v => ({ ...v, authDomain: e.target.value }))} />
          <label className="label">Project ID</label><input className="input w-full" value={firebaseWeb.projectId} onChange={e => setFirebaseWeb(v => ({ ...v, projectId: e.target.value }))} />
          <label className="label">App ID</label><input className="input w-full" value={firebaseWeb.appId} onChange={e => setFirebaseWeb(v => ({ ...v, appId: e.target.value }))} />
          <label className="label">Storage bucket (optional)</label><input className="input w-full" value={firebaseWeb.storageBucket} onChange={e => setFirebaseWeb(v => ({ ...v, storageBucket: e.target.value }))} />
          <label className="label">Messaging sender ID (optional)</label><input className="input w-full" value={firebaseWeb.messagingSenderId} onChange={e => setFirebaseWeb(v => ({ ...v, messagingSenderId: e.target.value }))} />
          <label className="label">Google OAuth Web Client ID (required for Google sign-in)</label><input className="input w-full" placeholder="...apps.googleusercontent.com" value={firebaseWeb.googleClientId} onChange={e => setFirebaseWeb(v => ({ ...v, googleClientId: e.target.value }))} />
          <label className="label">Firebase Admin service-account JSON</label>
          <textarea value={firebaseJson} onChange={e => setFirebaseJson(e.target.value)} rows={7} spellCheck={false} autoComplete="off" className="input w-full resize-y font-mono text-xs" placeholder={'{ "type": "service_account", ... }'} />
          <p className="text-xs text-muted">The service-account private key is sent over HTTPS and encrypted in the Nimbus database. Never share it in chat or public repositories.</p>
        </div>
      </Modal>

      <Modal open={cloudflareOpen} title="Connect Cloudflare" onClose={() => !busy && setCloudflareOpen(false)}>
        <div className="space-y-3">
          <p className="text-sm text-muted">Create an API token limited to the zone and DNS permissions Nimbus needs. Do not use your Global API Key.</p>
          <label className="label">Cloudflare API token</label><input type="password" autoComplete="off" className="input w-full" value={cfToken} onChange={e => setCfToken(e.target.value)} />
          <label className="label">Zone ID</label><input className="input w-full" value={cfZone} onChange={e => setCfZone(e.target.value)} />
          <div className="flex justify-end gap-2"><button className="btn-ghost" disabled={busy} onClick={() => setCloudflareOpen(false)}>Cancel</button><button className="btn-primary" disabled={busy || !cfToken || !cfZone} onClick={() => void connectCloudflare()}>{busy ? "Validating…" : "Validate & connect"}</button></div>
        </div>
      </Modal>

      <Modal open={driveOpen} title="Connect Google Drive" onClose={() => !busy && setDriveOpen(false)}>
        <div className="space-y-3">
          <p className="text-sm text-muted">Create a Google OAuth Web application client. Add this exact authorized redirect URI: <span className="font-mono break-all">{typeof window !== "undefined" ? window.location.origin : ""}/admin/settings</span>. Nimbus stores the refresh token encrypted and only requests the Drive file scope.</p>
          <label className="label">OAuth Client ID</label><input className="input w-full" value={googleClientId} onChange={e => setGoogleClientId(e.target.value)} />
          <label className="label">OAuth Client Secret</label><input type="password" autoComplete="off" className="input w-full" value={googleClientSecret} onChange={e => setGoogleClientSecret(e.target.value)} />
          <div className="flex justify-end gap-2"><button className="btn-ghost" disabled={busy} onClick={() => setDriveOpen(false)}>Cancel</button><button className="btn-primary" disabled={busy || !googleClientId || !googleClientSecret} onClick={() => void connectDrive()}>{busy ? "Opening Google…" : "Continue to Google"}</button></div>
        </div>
      </Modal>
      {node}
    </div>
  );
}


