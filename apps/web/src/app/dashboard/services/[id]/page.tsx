"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { api, ApiError, currentUser } from "@/lib/api";
import { CopyField, GlassCard, Modal, StatusBadge, Toast, useToast } from "@/components/glass";
import { ServiceAccess, SharedLogs } from "@/components/service-access";
import { ConsoleV2 } from "@/components/console-v2";
import { FileManager } from "@/components/file-manager";
import { MinecraftAddresses } from "@/components/minecraft-addresses";
import { MinecraftOptimize } from "@/components/minecraft-optimize";
import { MinecraftProperties } from "@/components/minecraft-properties";
import { MinecraftPlayers } from "@/components/minecraft-players";
import { MinecraftWorlds } from "@/components/minecraft-worlds";
import { PluginBrowser } from "@/components/plugin-browser";
import { ServiceBackupDownload } from "@/components/service-backup-download";
import { ServiceResourceGraphs } from "@/components/service-resource-graphs";
import { AdminServiceAllocations } from "@/components/allocation-controls";
import { ServicePillNavigation } from "@/components/react-bits-navigation";
import { PlanCountdown } from "@/components/plan-countdown";
import { ServiceOperations } from "@/components/service-operations";
import { SoftwareManager } from "@/components/software-manager";

interface ServiceDetail {
  access?:{delegated:boolean;permissions:string[]};
  _id: string;
  name: string;
  type: string;
  status: string;
  runtimeStatus?: string;
  ramMb: number;
  diskGb: number;
  cpuPercent: number;
  software?: string;
  softwareVersion?: string;
  subdomain?: string;
  expiresAt?: string;
  expiryPausedAt?: string | null;
  nodeId: { _id?: string; name?: string; ip?: string } | string;
  containerId?: string;
  installationQueuedAt?: string;
  replacementAllocationId?: string;
  activity?: { action: string; ok: boolean; detail?: string }[];
}

interface Telemetry {
  metrics: { running?: boolean; uptimeSeconds?: number; cpu?: string; memory?: string; network?: string; blockIO?: string; diskBytes?: number } | null;
  allocations: { host: string | null; port: number; protocol: string; published: boolean }[];
}

const address = (host: string, port: number) => `${host.includes(":") ? "[" + host + "]" : host}:${port}`;

const TABS = ["Overview", "Console", "Files", "Minecraft", "Players", "Worlds", "Plugins", "Mods", "Logs", "Properties", "Software", "Backups", "Network", "Settings", "Users"] as const;
type Tab = (typeof TABS)[number];

export default function ServicePage() {
  const params = useParams<{ id: string }>();
  const [loadError, setLoadError] = useState<string | null>(null);
  const [telemetry, setTelemetry] = useState<Telemetry | null>(null);
  const [service, setService] = useState<ServiceDetail | null>(null);
  const [requestedTab, setTab] = useState<Tab>("Overview");
  const shared=service?.access?.delegated===true;
  const can=(permission:string)=>!shared||service?.access?.permissions.includes(permission)===true;
  const tabPermissions:Partial<Record<Tab,string>>={Console:"console",Files:"files",Players:"players",Worlds:"worlds",Plugins:"plugins",Mods:"plugins",Logs:"logs",Properties:"properties",Software:"software",Backups:"backups",Network:"overview"};
  const allowed=(t:Tab)=>t==="Users"?service?.type==="minecraft"&&!shared&&currentUser()?.role==="customer":!shared||t==="Overview"||!!tabPermissions[t]&&can(tabPermissions[t]!);
  const tab=allowed(requestedTab)?requestedTab:"Overview";
  const [confirm, setConfirm] = useState<"reinstall" | null>(null);
  const [busy, setBusy] = useState(false);
  const [pendingPower,setPendingPower]=useState<"starting"|"stopping"|"restarting"|"installing"|null>(null);
  const powerLock=useRef(false);
  const requestVersion=useRef(0);
  const activeService=useRef(params.id);
  activeService.current=params.id;
  useEffect(()=>{powerLock.current=false;setPendingPower(null);setBusy(false);},[params.id]);
  const [fullscreen, setFullscreen] = useState(false);
  const [mcCommand, setMcCommand] = useState<string | null>(null);
  const [mcFile, setMcFile] = useState<string | null>(null);
  const { show, node } = useToast();

  const load = useCallback(async () => {
    const version=++requestVersion.current;
    const current=()=>version===requestVersion.current&&activeService.current===params.id;
    try {
      const next=await api.get<ServiceDetail>(`/services/${params.id}`);
      if(!current())return;
      setService(next);
      setLoadError(null);
    } catch (err) {
      if(!current())return;
      if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
        setService(null);
        setLoadError("This service is no longer available to your account.");
        return;
      }
      setLoadError(err instanceof Error ? err.message : "Failed to load service");
    }
  }, [params.id]);

  const transitioning=busy||!!pendingPower||["starting","stopping","restarting","installing","updating","running-unverified"].includes(service?.runtimeStatus??service?.status??"");
  useEffect(() => {
    if (!currentUser()) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      if (!document.hidden) await load();
      if (!cancelled) timer = setTimeout(refresh, transitioning ? 2000 : 7000);
    };
    void refresh();
    const onVisible=()=>{if(!document.hidden){clearTimeout(timer);void refresh();}};
    document.addEventListener("visibilitychange",onVisible);
    return () => { cancelled = true; clearTimeout(timer);document.removeEventListener("visibilitychange",onVisible); };
  }, [load,transitioning]);

  useEffect(() => {
    setTelemetry(null);
    if (tab !== "Overview" && tab !== "Network") return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      if (!document.hidden) {
        try {
          const data = await api.get<Telemetry>(`/services/${params.id}/telemetry`);
          if (!cancelled) setTelemetry(data);
        } catch { if (!cancelled) setTelemetry(null); }
      }
      if (!cancelled) timer = setTimeout(refresh, 10000);
    };
    void refresh();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [params.id, tab]);

  const power = async (action: "start" | "stop" | "restart" | "reinstall") => {
    if(powerLock.current)return;
    powerLock.current=true;
    const id=params.id;
    const transition={start:"starting",stop:"stopping",restart:"restarting",reinstall:"installing"} as const;
    setPendingPower(transition[action]);
    setBusy(true);
    ++requestVersion.current;
    show(action==="reinstall"?"Reinstall requested…":action[0].toUpperCase()+action.slice(1)+" requested…","info");
    try {
      const result=await api.post<{status:string}>(`/services/${id}/power/${action}`);
      if(activeService.current!==id)return;
      ++requestVersion.current;
      // The response confirms the lifecycle state, not Minecraft health.
      setService(row=>row?{...row,status:result.status,runtimeStatus:result.status==="online"?"running-unverified":result.status}:row);
      setPendingPower(null);
      show(action==="reinstall"?"Reinstall queued. Check installation status in Overview.":"Node confirmed "+action+"; checking live server state.","info");
    } catch (err) {
      if(activeService.current===id)show(err instanceof Error ? err.message : "Operation failed", "err");
    } finally {
      if(activeService.current===id){
        await load();
        setPendingPower(null);
        setBusy(false);
        setConfirm(null);
        powerLock.current=false;
      }
    }
  };

  if (!service) {
    return <GlassCard className="space-y-3 p-10 text-center text-sm text-muted">
      {loadError ? <>
        <p role="alert" className="text-red-300">{loadError}</p>
        <button className="btn-ghost" onClick={() => void load()}>Retry</button>
        <Link href="/dashboard/services" className="btn-ghost">Back to My Services</Link>
      </> : "Loading…"}
    </GlassCard>;
  }

  const isAdmin = ["owner", "admin"].includes(currentUser()?.role ?? "");
  const liveStatus = pendingPower ?? (loadError ? "unverified" : service.runtimeStatus ?? (service.status === "online" ? "unverified" : service.status));
  const powerDisabled=busy||["starting","stopping","restarting","installing","updating","node-offline"].includes(liveStatus);
  const metrics = liveStatus === "node-offline" || loadError ? null : telemetry?.metrics;
  const connections = (telemetry?.allocations ?? []).map(a => ({
    ...a,
    // Also suppress literal origin addresses from older API versions.
    host: service.type === "minecraft" && a.host && (/^[0-9.]+$/.test(a.host) || a.host.includes(":")) ? null : a.host,
  }));
  const connection = connections.find(a => a.protocol === "tcp" && a.published && a.host)
    ?? connections.find(a => a.protocol === "tcp" && a.host)
    ?? connections.find(a => a.protocol === "tcp" && a.published)
    ?? connections.find(a => a.protocol === "tcp");
  const mappingVerified = connection?.published && metrics?.running === true && liveStatus !== "node-offline";
  const connectionStatus = liveStatus === "node-offline" ? "Compute node offline" : !telemetry ? "Checking allocation…" : !connection ? "No TCP allocation"
    : !connection.host ? "Hostname not configured" : metrics?.running === false ? "Server stopped"
    : mappingVerified ? "Port mapping verified" : "Assigned · not verified";
  const uptime = metrics?.running === false ? "Stopped" : metrics?.running === true && typeof metrics.uptimeSeconds === "number" && Number.isFinite(metrics.uptimeSeconds) && metrics.uptimeSeconds >= 0 ? Math.floor(metrics.uptimeSeconds/86400)+"d "+Math.floor(metrics.uptimeSeconds%86400/3600)+"h "+Math.floor(metrics.uptimeSeconds%3600/60)+"m "+Math.floor(metrics.uptimeSeconds%60)+"s" : "Unavailable";
  const diskUsage = metrics?.diskBytes === undefined ? "Unavailable" : `${(metrics.diskBytes / 1024 ** 3).toFixed(2)} GiB`;

  return (
    <div className="space-y-6">
      <Link href={isAdmin ? "/admin/services" : "/dashboard/services"} className="inline-block text-sm text-muted hover:text-white">← {isAdmin ? "All Services" : "My Services"}</Link>
      {loadError && <p role="alert" className="text-sm text-red-300">Could not refresh service: {loadError}</p>}
      {/* Header + power controls */}
      <header className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-semibold">{service.name}</h1>
            <span role="status" aria-live="polite"><StatusBadge status={liveStatus} /></span>
          </div>
          <p className="mt-1 text-sm text-muted">
            {service.type} · {typeof service.nodeId === "object" ? service.nodeId?.name : ""}
          </p>
        </div>
        <div className="grid grid-cols-4 gap-2">
          <button className="btn-primary !px-3" disabled={!can("power") || powerDisabled} onClick={() => void power("start")}>{pendingPower==="starting"?"Starting…":"Start"}</button>
          <button className="btn-ghost !px-3" disabled={!can("power") || powerDisabled} onClick={() => void power("stop")}>{pendingPower==="stopping"?"Stopping…":"Stop"}</button>
          <button className="btn-ghost !px-3" disabled={!can("power") || powerDisabled} onClick={() => void power("restart")}>{pendingPower==="restarting"?"Restarting…":"Restart"}</button>
          <button className="btn-danger !px-3" disabled={!can("reinstall") || powerDisabled} onClick={() => setConfirm("reinstall")}>Reinstall</button>
        </div>
      </header>

      {liveStatus === "node-offline" && <p role="alert" className="text-sm text-red-300">The compute node is offline or its heartbeat is stale. The server cannot be verified until the node reconnects.</p>}
      {["unverified","running-unverified","ip-mismatch","unhealthy","paused"].includes(liveStatus) && <p role="status" className="text-sm text-amber-300">Server availability is not verified. Check the node and server health before attempting to join.</p>}
      {/* Tabs */}
      <ServicePillNavigation tabs={TABS.filter((t) => allowed(t) && (!["Properties", "Minecraft", "Players", "Worlds", "Plugins", "Mods", "Logs"].includes(t) || service.type === "minecraft") && !(t === "Settings" && service.type === "minecraft"))} active={tab} onSelect={value=>setTab(value as Tab)}/>

      {tab === "Overview" && service.status === "installing" && <GlassCard className="p-4"><p className="text-sm text-muted">Installation is in progress. Wait for the node to confirm completion before using power controls.</p></GlassCard>}
      {tab === "Overview" && service.status === "error" && <GlassCard className="p-4"><p role="alert" className="text-sm text-red-300">{[...(service.activity ?? [])].reverse().find(item => item.action === "install" && !item.ok)?.detail ?? "Installation failed. Contact your administrator for the node diagnostics."}</p></GlassCard>}
      {tab === "Overview" && service.type === "minecraft" && (
        <GlassCard className="p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold">Minecraft server address</h2>
            <span className={`text-xs font-medium ${mappingVerified && connection?.host ? "text-emerald-300" : "text-amber-300"}`}>{connectionStatus}</span>
          </div>
          {connection?.host ? <>
            <div className="mt-3">
              {shared ? <CopyField label="Server address" value={address(connection.host,connection.port)}/> : <MinecraftAddresses serviceId={service._id} defaultAddress={address(connection.host, connection.port)} />}
            </div>
            <p className="mt-3 text-sm text-muted">{metrics?.running === false ? "Start the server before joining." : mappingVerified ? "Enter this address in Minecraft Java Multiplayer. The port mapping is confirmed; DNS and firewall reachability still need to be checked." : "The address is assigned, but the node has not confirmed the port mapping. Players may not be able to connect yet."}</p>
          </> : <p className="mt-3 text-sm text-muted">{!telemetry ? "Waiting for connection details from the panel." : connection ? "Ask your administrator to configure a public DNS hostname in Admin → Allocations." : "No public TCP allocation is assigned. Contact your administrator to configure a game port."}</p>}
        </GlassCard>
      )}
      {tab === "Overview" && isAdmin && service.replacementAllocationId && !service.installationQueuedAt && <GlassCard className="space-y-2 p-4"><p className="text-sm text-amber-300">Allocation replacement did not finish. Retry the requested port, or choose a different free port below.</p><button className="btn-ghost text-xs" disabled={busy} onClick={async () => { setBusy(true); try { await api.post(`/services/${service._id}/replace-allocation`, { allocationId: service.replacementAllocationId }); show("Replacement queued", "info"); await load(); } catch (e) { show(e instanceof Error ? e.message : "Retry failed", "err"); } finally { setBusy(false); } }}>Retry allocation replacement</button></GlassCard>}
      {tab === "Overview" && isAdmin && <AdminServiceAllocations serviceId={service._id} nodeId={typeof service.nodeId === "string" ? service.nodeId : service.nodeId?._id ?? ""} minecraft={service.type === "minecraft"} />}
      {tab === "Overview" && service.type === "minecraft" && (can("properties")||can("files")) && <MinecraftOptimize serviceId={service._id} stopped={metrics?.running === false && service.status === "offline"} />}
      {tab === "Overview" && !shared && <ServiceOperations serviceId={service._id} type={service.type}/>}
      {tab === "Overview" && <ServiceResourceGraphs metrics={metrics??null} cpu={service.cpuPercent} ram={service.ramMb} disk={service.diskGb} />}
      {tab === "Overview" && (
        <div className="grid gap-4 md:grid-cols-2">
          <GlassCard className="p-6">
            <h2 className="mb-4 text-sm font-semibold uppercase tracking-wider text-muted">{service.type === "minecraft" ? "Server software" : "Connection details"}</h2>
            <div className="space-y-2">
              {service.type !== "minecraft" && (connection?.published && connection.host ? <CopyField label="Server address" value={address(connection.host, connection.port)} /> : <p className="text-sm text-muted">{telemetry ? "No verified published port. Contact your administrator." : "Checking connection…"}</p>)}
              {service.type === "minecraft" && <CopyField label="Minecraft version" value={service.softwareVersion} />}
              <CopyField label="Software" value={service.software} />
            </div>
          </GlassCard>
          <GlassCard className="p-6">
            <h2 className="mb-4 text-sm font-semibold uppercase tracking-wider text-muted">Resources</h2>
            <dl className="tnum space-y-2 text-sm">
              <div className="flex justify-between"><dt className="text-muted">CPU usage / limit</dt><dd>{metrics?.cpu ?? "Unavailable"} / {service.cpuPercent}%</dd></div>
              <div className="flex justify-between"><dt className="text-muted">Memory usage / limit</dt><dd>{metrics?.memory ?? `Unavailable / ${service.ramMb} MB`}</dd></div>
              <div className="flex justify-between"><dt className="text-muted">Data size / plan</dt><dd>{diskUsage} / {service.diskGb} GB</dd></div>
              <div className="flex justify-between"><dt className="text-muted">Network RX / TX</dt><dd>{metrics?.network ?? "Unavailable"}</dd></div>
              <div className="flex justify-between"><dt className="text-muted">Disk read / write</dt><dd>{metrics?.blockIO ?? "Unavailable"}</dd></div>
              <div className="flex justify-between"><dt className="text-muted">Server uptime</dt><dd>{uptime}</dd></div>
              <div className="flex justify-between"><dt className="text-muted">Container state</dt><dd>{metrics?.running === undefined ? "Unavailable" : metrics.running ? "Running" : "Stopped"}</dd></div>
              <div className="space-y-2 border-t border-white/10 pt-3"><dt className="text-muted">Plan time remaining</dt><dd><PlanCountdown expiresAt={service.expiresAt} expiryPausedAt={service.expiryPausedAt}/></dd></div>
              {service.expiresAt ? (
                <div className="flex justify-between"><dt className="text-muted">Expires</dt><dd>{service.expiryPausedAt?"Recalculated when node reconnects":new Date(service.expiresAt).toLocaleDateString()}</dd></div>
              ) : null}
            </dl>
          </GlassCard>
        </div>
      )}

      {tab === "Console" && (
        <ConsoleV2
          serviceId={service._id}
          type={service.type}
          status={liveStatus}
          fullscreen={fullscreen}
          onToggleFullscreen={() => setFullscreen((f) => !f)}
          initialCommand={mcCommand}
          onInitialCommandSent={() => setMcCommand(null)}
        />
      )}

      {tab === "Files" && <FileManager key="files" serviceId={service._id} initialPath={mcFile ?? undefined} onPathConsumed={() => setMcFile(null)} />}

      {tab === "Plugins" && service.type === "minecraft" && <div className="space-y-3">
        <PluginBrowser mode="plugins" serviceId={service._id} software={service.software} game={service.softwareVersion}/>
        <button className="btn-ghost" onClick={()=>{setMcFile("/plugins");setTab("Files");}}>Manage installed plugin files</button>
        
      </div>}

      {tab === "Players" && service.type === "minecraft" && <MinecraftPlayers key={service._id} serviceId={service._id} canControl={can("console")} />}
      {tab === "Worlds" && service.type === "minecraft" && <MinecraftWorlds serviceId={service._id} stopped={service.status === "offline"} browse={(path)=>{setMcFile(path);setTab("Files");}} />}
      {tab === "Mods" && service.type === "minecraft" && <div className="space-y-3"><PluginBrowser mode="mods" serviceId={service._id} software={service.software} game={service.softwareVersion}/><button className="btn-ghost" onClick={()=>{setMcFile("/mods");setTab("Files");}}>Manage installed mods</button></div>}
      {tab === "Logs" && service.type === "minecraft" && (shared ? <SharedLogs serviceId={service._id}/> : <FileManager key="logs" serviceId={service._id} initialPath="/logs" />)}

      {tab === "Properties" && service.type === "minecraft" && <div className="space-y-4">
        <MinecraftProperties serviceId={service._id} />
        <GlassCard className="p-5 space-y-3">
          <h2 className="font-semibold">Worlds, mods & players</h2>
          <p className="text-sm text-muted">Manage world files, install compatible mods and run player administration commands without changing your existing world.</p>
          <div className="flex flex-wrap gap-2">
            <button className="btn-ghost" onClick={()=>setTab("Worlds")}>World files</button>
            <button className="btn-ghost" onClick={()=>setTab("Mods")}>Browse mods</button>
            <button className="btn-ghost" onClick={()=>{setMcFile("/mods");setTab("Files");}}>Installed mods</button>
            <button className="btn-ghost" onClick={()=>setTab("Players")}>Player manager</button>
          </div>
        </GlassCard>
      </div>}

      {tab === "Software" && <SoftwareManager serviceId={service._id} serviceType={service.type} />}

      {tab === "Minecraft" && service.type === "minecraft" && (
        <div className="grid gap-4 lg:grid-cols-2">
          <GlassCard className="p-6">
            <h2 className="font-semibold">Player & server commands</h2>
            <p className="mt-1 text-xs text-muted">
              One-tap server commands sent through the console. Advanced commands in the Console tab.
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              {["list", "whitelist list", "banlist players"].map((cmd) => (
                <button
                  key={cmd}
                  className="btn-ghost !px-3 !py-1.5 text-xs"
                  onClick={() => {
                    setTab("Console");
                    setMcCommand(cmd);
                  }}
                >
                  {cmd}
                </button>
              ))}
            </div>
            <h3 className="mt-6 text-sm font-semibold">Whitelist a player</h3>
            <form
              className="mt-2 flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const name = String(new FormData(e.currentTarget).get("player") ?? "").trim();
                if (name) {
                  setMcCommand(`whitelist add ${name}`);
                  setTab("Console");
                }
              }}
            >
              <input name="player" required className="input font-mono text-xs" placeholder="Steve" aria-label="Player name" />
              <button className="btn-primary !px-4 text-xs" type="submit">Add</button>
            </form>
            <h3 className="mt-4 text-sm font-semibold">OP a player</h3>
            <form
              className="mt-2 flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const name = String(new FormData(e.currentTarget).get("player2") ?? "").trim();
                if (name) {
                  setMcCommand(`op ${name}`);
                  setTab("Console");
                }
              }}
            >
              <input name="player2" required className="input font-mono text-xs" placeholder="Steve" aria-label="Player name to OP" />
              <button className="btn-primary !px-4 text-xs" type="submit">OP</button>
            </form>
          </GlassCard>
          <GlassCard className="p-6">
            <h2 className="font-semibold">Server configuration</h2>
            <p className="mt-1 text-xs text-muted">
              Key files open in the built-in editor (Files tab):
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              {["server.properties", "eula.txt"].map((f) => (
                <button
                  key={f}
                  className="btn-ghost !px-3 !py-1.5 font-mono text-xs"
                  onClick={() => {
                    setMcFile(f);
                    setTab("Files");
                  }}
                >
                  {f}
                </button>
              ))}
            </div>
            <h3 className="mt-6 text-sm font-semibold">World folders</h3>
            <p className="mt-1 text-xs text-muted">
              Browse, upload, download and back up worlds in the Files tab (world_nether,
              world_the_end, or your custom world folders). Changing a seed requires generating a
              NEW world — editing server.properties never regenerates an existing world.
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              {["world", "world_nether", "world_the_end", "plugins", "logs"].map((f) => (
                <button
                  key={f}
                  className="btn-ghost !px-3 !py-1.5 font-mono text-xs"
                  onClick={() => {
                    setMcFile(f + "/");
                    setTab("Files");
                  }}
                >
                  {f}/
                </button>
              ))}
            </div>
            <p className="mt-4 text-[11px] leading-relaxed text-muted">
              Plugin/mod installs: use the Plugins tab or binary upload to put .jar files into plugins/
              (Bukkit/Spigot/Paper) or mods/ (Fabric/Forge/NeoForge) — the server loads them on next restart.
              Plugins and mods are different ecosystems; a Bukkit plugin never runs as a Fabric mod.
            </p>
          </GlassCard>
        </div>
      )}
      {tab === "Minecraft" && service.type !== "minecraft" ? null : null}

      {tab === "Backups" && <div role="note" className="rounded-xl border border-amber-400/30 bg-amber-400/10 p-4 text-sm"><strong className="text-amber-300">Download a backup before your plan ends</strong><p className="mt-1">When a finite plan expires, this service is permanently deleted from Nimbus and panel backup access is lost. Save a copy to your own device before expiry.</p>{service.expiresAt && <p className="mt-2 font-medium">Plan ends: {new Date(service.expiresAt).toLocaleString()}</p>}</div>}
      {tab === "Backups" && service.type === "minecraft" && <ServiceBackupDownload serviceId={service._id} />}
      {tab === "Backups" && (
        <GlassCard className="p-6">
          <button
            className="btn-primary"
            onClick={() =>
              void api
                .post("/backups", { serviceId: service._id })
                .then(() => show("Backup queued", "ok"))
                .catch((e: Error) => show(e.message, "err"))
            }
          >
            Create Google Drive backup
          </button>
          <Link href="/dashboard/backups" className="btn-ghost ml-2">Manage backups</Link>
          <p className="mt-3 text-xs text-muted">
            Snapshots include sha256 integrity checksums. Scheduled backups can be enabled after
            connecting Google Drive in Account → Backups.
          </p>
        </GlassCard>
      )}

      {tab === "Network" && (
        <GlassCard className="space-y-3 p-6">
          <h2 className="font-semibold">Network allocations</h2>
          {connections.map((allocation, i) => <div className="space-y-1" key={`${allocation.host}-${allocation.port}-${i}`}>{allocation.host ? <CopyField label={`${allocation.protocol.toUpperCase()} address`} value={address(allocation.host, allocation.port)} /> : <p className="text-sm text-muted">Public hostname not configured.</p>}<p className="text-xs text-muted">{allocation.published ? "Container port mapping confirmed; DNS and firewall must be configured." : "Port mapping not verified."}</p></div>)}
          {!connections.length && <p className="text-sm text-muted">No assigned allocations. Contact your administrator.</p>}
        </GlassCard>
      )}

      {tab === "Users" && <ServiceAccess serviceId={service._id}/>}
      {tab === "Settings" && (
        <GlassCard className="p-6 text-sm text-muted">
          Service-level settings (startup command, environment variables, recovery policy) are
          managed by your administrator per plan policy. Contact support to request changes.
        </GlassCard>
      )}

      {/* Destructive confirmation */}
      <Modal open={confirm === "reinstall"} title="Reinstall service?" onClose={() => setConfirm(null)}>
        <p className="text-sm text-muted">
          {service.type === "minecraft" ? "Reinstall recreates the Minecraft container using the selected software and version, keeping existing worlds, files, plan and port allocation. Download a backup first." : "Reinstalling wipes service data. Download a backup first — existing data cannot be recovered afterwards."}
        </p>
        <div className="mt-5 flex gap-2">
          <button className="btn-danger flex-1" disabled={powerDisabled} onClick={() => void power("reinstall")}>
            Reinstall now
          </button>
          <button className="btn-ghost flex-1" onClick={() => setConfirm(null)}>Cancel</button>
        </div>
      </Modal>

      {node}
    </div>
  );
}



