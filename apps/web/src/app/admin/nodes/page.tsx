"use client";

import { HoldToConfirm, confirmDeletion } from "@/components/action-confirmation";
import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { api, currentUser } from "@/lib/api";
import { GlassCard, Modal, StatusBadge, Toast, useToast } from "@/components/glass";

interface ConnectionInfo {
  status: "online" | "degraded" | "offline" | "enrolling" | "maintenance";
  heartbeatFresh: boolean;
  agentReachable: boolean | null;
  checkedAt: string | null;
  note: string;
  publicIpStatus?: "matched" | "mismatch" | "unverified";
  observedPublicIp?: string | null;
  publicIpSource?: "aws-imdsv2" | "https-egress" | null;
  addressNote?: string;
}

function NodeConnection({ connection }: { connection?: ConnectionInfo }) {
  const labels = { online: "Agent & IP verified", degraded: connection?.agentReachable === true ? connection.publicIpStatus === "mismatch" ? "Public IP mismatch" : "Public IP unverified" : "Command connection failed", offline: "Heartbeat offline", enrolling: "Awaiting enrollment", maintenance: "Maintenance" };
  const colors = { online: "text-green-400", degraded: "text-red-400", offline: "text-red-400", enrolling: "text-amber-300", maintenance: "text-amber-300" };
  return <span className={`text-xs font-medium ${connection?.status === "online" && connection.publicIpStatus !== "matched" ? "text-amber-300" : connection ? colors[connection.status] : "text-muted"}`}>{connection?.status === "online" && connection.publicIpStatus !== "matched" ? "Public IP unverified" : connection ? labels[connection.status] : "Not verified"}</span>;
}

interface NodeRow {
  agentTargetCommit?:string;
  agentTargetSetAt?:string;
  _id: string;
  name: string;
  ip: string;
  agentPrivateIp?: string;
  autoPublicIpSync?: boolean;
  gameIngressHostname?:string;
  agentUrl?: string;
  sshPort: number;
  sshUsername: string;
  location?: string;
  os?: string;
  online: boolean;
  connection?: ConnectionInfo;
  status: string;
  maintenanceMode: boolean;
  cpuCores: number;
  ramTotalMb: number;
  diskTotalGb: number;
  lastHeartbeatAt?: string;
  lastHeartbeat?: {
    cpuPercent?: number;
    ramUsedBytes?: number;
    ramTotalBytes?: number;
    diskUsedBytes?: number;
    diskTotalBytes?: number;
    containersRunning?: number;
    agentVersion?: string;
  } | null;
}

interface WorkloadRow {
  _id: string;
  name: string;
  type: string;
  status: string;
  ramMb: number;
  diskGb: number;
}

interface AllocationRow {
  _id: string;
  ip: string;
  port: number;
  protocol: string;
  serviceId?: { name?: string } | null;
}

interface HealthInfo {
  online: boolean;
  heartbeatAgeSeconds: number | null;
  connection?: ConnectionInfo;
  note: string;
  lastHeartbeat?: NodeRow["lastHeartbeat"];
}

const GB = (mb: number) => `${(mb / 1024).toFixed(1)} GB`;

export default function AdminNodes() {
  const [quota,setQuota]=useState<{required:boolean;configured:boolean;status:string}|null>(null);
  const checkQuota=async(id:string)=>{try{setQuota(await api.get<{required:boolean;configured:boolean;status:string}>(`/nodes/${id}/disk-quota`));}catch(e){show(e instanceof Error?e.message:"Quota check failed","err");}};
  const [agentTarget,setAgentTarget]=useState("");
  const saveAgentTarget=async(id:string)=>{try{await api.post(`/nodes/${id}/agent-target`,{commit:agentTarget.trim()});setDetail(d=>d?{...d,agentTargetCommit:agentTarget.trim()}:d);show("Agent target recorded; run the pinned upgrade on this node","ok");await load();}catch(e){show(e instanceof Error?e.message:"Target update failed","err");}};
  const [diagnostic,setDiagnostic]=useState("");
  const [diagBusy,setDiagBusy]=useState(false);
  const runDiagnostic=async(id:string,action:string)=>{setDiagBusy(true);setDiagnostic("");try{const result=await api.post<{output:string}>(`/nodes/${id}/diagnostics`,{action});setDiagnostic(result.output||"No output");}catch(e){setDiagnostic(e instanceof Error?e.message:"Diagnostic failed");}finally{setDiagBusy(false);}};
  const [bin,setBin]=useState<{_id:string;name:string;recycledAt:string}[]|null>(null);
  const [binOpen,setBinOpen]=useState(false);
  const [binError,setBinError]=useState("");
  const loadBin=async()=>{setBin(null);setBinError("");try{setBin(await api.get<{_id:string;name:string;recycledAt:string}[]>("/nodes/recycle"));}catch(e){setBinError(e instanceof Error?e.message:"Recycle bin unavailable");}};
  const binAction=async(id:string,action:"restore"|"purge")=>{if(action==="purge"&&!await confirmDeletion("Permanently remove this empty node registration? The remote machine is not wiped."))return;try{await api.post(`/nodes/${id}/recycle/${action}`,{});await loadBin();await load();show(action==="restore"?"Node restored in maintenance mode":"Node registration removed","ok");}catch(e){show(e instanceof Error?e.message:"Recycle action failed","err");}};
  const [nodes, setNodes] = useState<NodeRow[]>([]);
  const [nodesLoadError, setNodesLoadError] = useState(false);
  const loadSequence = useRef(0);
  const [open, setOpen] = useState(false);
  const [provider, setProvider] = useState<"aws" | "vps">("vps");
  const [enroll, setEnroll] = useState<{ name: string; token: string; forceReenroll?: boolean } | null>(null);
  const [detail, setDetail] = useState<NodeRow | null>(null);
  const [workloads, setWorkloads] = useState<WorkloadRow[] | null>(null);
  const [allocs, setAllocs] = useState<AllocationRow[] | null>(null);
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [checkingAgent, setCheckingAgent] = useState(false);
  const [poolBusy,setPoolBusy]=useState(false);
  const [poolResult,setPoolResult]=useState<{nodeId:string;hostname:string|null;created:number;skipped:number}|null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteMode, setDeleteMode] = useState<"safe" | "force">("safe");
  const [confirmName, setConfirmName] = useState("");
  const [reauthPassword, setReauthPassword] = useState("");
  const [deleteInfo, setDeleteInfo] = useState<{ workloads: { name: string; type: string; status: string }[]; allocationsInUse: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const { show, node } = useToast();
  const [role, setRole] = useState<string>("customer");

  useEffect(() => {
    setRole(currentUser()?.role ?? "customer");
  }, []);

  const load = useCallback(async () => {
    const sequence = ++loadSequence.current;
    try {
      const res = await api.get<{ items?: NodeRow[] } | NodeRow[]>("/nodes");
      if (sequence !== loadSequence.current) return;
      const rows = Array.isArray(res) ? res : res.items ?? [];
      setNodes(rows);
      setDetail(previous => previous ? rows.find(n => n._id === previous._id) ?? null : null);
      setNodesLoadError(false);
    } catch (err) {
      if (sequence !== loadSequence.current) return;
      setNodesLoadError(true);
      show(err instanceof Error ? err.message : "Failed to load nodes", "err");
    }
  }, [show]);

  useEffect(() => {
    void load();
    const t = setInterval(() => { if (document.visibilityState === "visible") void load(); }, 30_000);
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => { clearInterval(t); window.removeEventListener("focus", onFocus); };
  }, [load]);

  const openDetails = async (n: NodeRow) => {
    setDetail(n);setDiagnostic("");setQuota(null);setAgentTarget(n.agentTargetCommit??"");
    setHealth(null);
    setWorkloads(null);
    setAllocs(null);
    try {
      setWorkloads(await api.get<WorkloadRow[]>(`/nodes/${n._id}/workloads`));
      setAllocs(await api.get<AllocationRow[]>(`/nodes/${n._id}/allocations`));
    } catch (err) {
      show(err instanceof Error ? err.message : "Failed to load node details", "err");
    }
  };

  const refreshHealth = async () => {
    if (!detail) return;
    try {
      setHealth(await api.post<HealthInfo>(`/nodes/${detail._id}/refresh-health`));
      void load();
    } catch (err) {
      show(err instanceof Error ? err.message : "Health check failed", "err");
    }
  };

  const checkAgent = async () => {
    if (!detail || checkingAgent) return;
    setCheckingAgent(true);
    try {
      const result = await api.post<{ reachable: boolean; note: string }>(`/nodes/${detail._id}/check-agent`);
      show(result.note, result.reachable ? "ok" : "err");
      void load();
    } catch (err) {
      show(err instanceof Error ? err.message : "Agent connection check failed", "err");
    } finally {
      setCheckingAgent(false);
    }
  };

  const createGamePool=async(e:FormEvent<HTMLFormElement>)=>{
    e.preventDefault();
    if(!detail||poolBusy||nodesLoadError||detail.connection?.status!=="online"||detail.connection.publicIpStatus!=="matched")return;
    const nodeId=detail._id;
    const form=new FormData(e.currentTarget);
    setPoolBusy(true);setPoolResult(null);
    try{
      const result=await api.post<{created:number;skipped:number;hostname:string|null}>("/allocations/bulk",{nodeId,start:Number(form.get("start")),end:Number(form.get("end")),managedDns:true});
      setPoolResult({nodeId,...result});
      const allocations=await api.get<AllocationRow[]>(`/nodes/${nodeId}/allocations`);
      setAllocs(allocations);
      show("Game port pool saved. Check DNS propagation and game firewall before assigning services.","ok");
    }catch(error){show(error instanceof Error?error.message:"Could not create game port pool","err");}
    finally{setPoolBusy(false);}
  };

  const create = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (creating) return;
    const f = new FormData(e.currentTarget);
    setCreating(true);
    try {
      const res = await api.post<{ node: NodeRow; enrollmentToken: string }>("/nodes", {
        provider,
        autoPublicIpSync: f.get("autoPublicIpSync")==="on",
        name: f.get("name"),
        ip: f.get("ip"),
        agentPrivateIp: f.get("agentPrivateIp") || "",
        gameIngressHostname: f.get("gameIngressHostname") || "",
        sshPort: Number(f.get("sshPort") || 22),
        sshUsername: f.get("sshUsername") || "root",
        os: f.get("os"),
        location: f.get("location"),
        cpuCores: Number(f.get("cpuCores")),
        ramTotalMb: Number(f.get("ramTotalMb")),
        diskTotalGb: Number(f.get("diskTotalGb")),
      });
      // Show the saved node immediately, even if the subsequent list refresh fails.
      setNodes((existing) => existing.some((n) => n._id === res.node._id) ? existing : [...existing, res.node]);
      setOpen(false);
      setEnroll({ name: res.node.name, token: res.enrollmentToken });
      show("Node registered. Install the agent to bring it online.", "ok");
      void load();
    } catch (err) {
      show(err instanceof Error ? `Node creation failed: ${err.message}` : "Failed to add node", "err");
    } finally {
      setCreating(false);
    }
  };

  const toggleMaintenance = async (n: NodeRow) => {
    await api.post(`/nodes/${n._id}/maintenance`, { enabled: !n.maintenanceMode });
    void load();
    if (detail?._id === n._id) setDetail({ ...detail, maintenanceMode: !n.maintenanceMode });
  };

  const revokeCredentials = async () => {
    if (!detail) return;
    if (!confirm(`Revoke agent credentials for "${detail.name}"? The running agent will be locked out until re-enrollment.`)) return;
    try {
      const res = await api.post<{ enrollmentToken: string }>(`/nodes/${detail._id}/revoke-credentials`);
      setEnroll({ name: detail.name, token: res.enrollmentToken, forceReenroll: true });
      setDetail(null);
      void load();
    } catch (err) {
      show(err instanceof Error ? err.message : "Revocation failed", "err");
    }
  };

  const openDelete = async () => {
    if (!detail) return;
    setDeleteMode("safe");
    setConfirmName("");
    setReauthPassword("");
    setDeleteInfo(null);
    setDeleteOpen(true);
    try {
      const wl = await api.get<WorkloadRow[]>(`/nodes/${detail._id}/workloads`);
      const al = await api.get<AllocationRow[]>(`/nodes/${detail._id}/allocations`);
      setDeleteInfo({
        workloads: wl.map((w) => ({ name: w.name, type: w.type, status: w.status })),
        allocationsInUse: al.filter((a) => a.serviceId).length,
      });
    } catch {
      setDeleteInfo(null);
    }
  };

  // Use the shared same-origin API client; a localhost fallback breaks production.
  const deleteNodeWithBody = async () => {
    if (!detail || busy) return;
    if (deleteMode === "safe" && (deleteInfo === null || deleteInfo.workloads.length > 0 || deleteInfo.allocationsInUse > 0)) {
      show("Safe Delete requires a verified empty node. Remove or migrate workloads and allocations first.", "err");
      return;
    }
    setBusy(true);
    try {
      const result = deleteMode==="safe"?await api.post<{note?:string}>(`/nodes/${detail._id}/recycle`,{}):await api.del<{ note?: string }>(`/nodes/${detail._id}`, {
        mode: deleteMode,
        confirmName: deleteMode === "force" ? confirmName : undefined,
        password: deleteMode === "force" ? reauthPassword : undefined,
      });
      setDeleteOpen(false);
      setDetail(null);
      show(result.note ?? "Node moved to recycle bin in maintenance mode", "ok");
      await load();
    } catch (err) {
      show(err instanceof Error ? `Delete failed: ${err.message}` : "Delete failed", "err");
    } finally {
      setBusy(false);
    }
  };

  const saveEdit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!detail) return;
    const f = new FormData(e.currentTarget);
    try {
      const updated = await api.patch<NodeRow>(`/nodes/${detail._id}`, {
        autoPublicIpSync: f.get("autoPublicIpSync")==="on",
        name: f.get("name"),
        ip: f.get("ip"),
        agentPrivateIp: f.get("agentPrivateIp") || "",
        gameIngressHostname: f.get("gameIngressHostname") || "",
        sshPort: Number(f.get("sshPort") || 22),
        sshUsername: f.get("sshUsername") || "root",
        location: f.get("location"),
        cpuCores: Number(f.get("cpuCores")),
        ramTotalMb: Number(f.get("ramTotalMb")),
        diskTotalGb: Number(f.get("diskTotalGb")),
      });
      ++loadSequence.current;
      setDetail(updated);
      setNodes(rows => rows.map(n => n._id === updated._id ? updated : n));
      setHealth(null);
      setEditOpen(false);
      show("Node updated", "ok");
      void load();
    } catch (err) {
      show(err instanceof Error ? err.message : "Update failed", "err");
    }
  };

  const enrollCommand = (token: string, forceReenroll = false) => {
    const origin = typeof window !== "undefined" ? window.location.origin : "https://YOUR-PANEL-DOMAIN";
    return "curl -fsSL https://raw.githubusercontent.com/notdotsxbz/Nimbus-Panel/main/installer/install-node.sh | sudo bash -s -- --api " + origin + " --token " + token + (forceReenroll ? " --force-reenroll" : "");
  };

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Nodes</h1>
          <p className="mt-1 text-sm text-muted">Remote compute nodes running the Go agent.</p>
        </div>
        <div className="flex gap-2"><button className="btn-ghost" onClick={()=>{setBinOpen(!binOpen);if(!binOpen)void loadBin();}}>Recycle bin</button><button className="btn-primary" onClick={() => setOpen(true)}>Add Node</button></div>
      </header>

      {binOpen&&<GlassCard className="p-4"><h2 className="font-semibold">Node recycle bin</h2><p className="text-sm text-muted">Empty nodes remain in maintenance mode until restored or permanently removed.</p>{binError?<p className="text-err">{binError}</p>:bin===null?<p>Loading…</p>:!bin.length?<p className="text-muted">No recycled nodes.</p>:bin.map(row=><div key={row._id} className="flex flex-wrap gap-2 items-center border-t border-white/10 py-2"><span className="flex-1">{row.name}</span><button className="btn-ghost text-xs" onClick={()=>void binAction(row._id,"restore")}>Restore</button><button className="btn-danger text-xs" onClick={()=>void binAction(row._id,"purge")}>Permanently remove</button></div>)}</GlassCard>}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {nodes.map((n) => (
          <GlassCard key={n._id} className="animate-rise p-5">
            <div className="flex items-start justify-between">
              <div>
                <p className="font-semibold">{n.name}</p>
                <p className="tnum mt-0.5 text-xs text-muted">{n.ip} · {n.location ?? "unknown"}</p>
              </div>
              <NodeConnection connection={nodesLoadError ? undefined : n.connection} />
            </div>
            <dl className="tnum mt-4 grid grid-cols-3 gap-2 text-center text-xs">
              <div className="glass-soft py-2"><dt className="text-muted">CPU</dt><dd className="font-medium">{n.cpuCores} cores</dd></div>
              <div className="glass-soft py-2"><dt className="text-muted">RAM</dt><dd className="font-medium">{GB(n.ramTotalMb)}</dd></div>
              <div className="glass-soft py-2"><dt className="text-muted">Disk</dt><dd className="font-medium">{n.diskTotalGb} GB</dd></div>
            </dl>
            <p className="mt-3 text-[11px] text-muted">
              Last heartbeat: {n.lastHeartbeatAt ? new Date(n.lastHeartbeatAt).toLocaleString() : "never"}
            </p>
            <p className="mt-1 text-xs text-muted break-all">Agent endpoint: {n.agentUrl ?? "Not configured"}</p>
            <p className="mt-1 text-xs text-muted">Command check: {nodesLoadError ? "Unavailable" : n.connection?.checkedAt ? new Date(n.connection.checkedAt).toLocaleTimeString() : "Not verified"}{n.connection?.agentReachable === true && !nodesLoadError ? " · authenticated" : ""}</p>
            <p className="mt-1 text-xs text-muted">Public IP: {nodesLoadError ? "Unavailable" : n.connection?.publicIpStatus === "matched" ? "Matches node" : n.connection?.publicIpStatus === "mismatch" ? "Mismatch — observed " + n.connection.observedPublicIp : "Unverified"}</p>
            <div className="mt-4 flex gap-2">
              <button className="btn-ghost flex-1 text-xs" onClick={() => void openDetails(n)}>Details</button>
              <button className="btn-ghost flex-1 text-xs" onClick={() => void toggleMaintenance(n)}>
                {n.maintenanceMode ? "Exit drain" : "Drain node"}
              </button>
            </div>
          </GlassCard>
        ))}
        {nodesLoadError ? <p className="text-sm text-red-400 md:col-span-2 xl:col-span-3">Could not refresh the node list. Your registered nodes may still exist. Try refreshing later.</p> : null}
        {nodes.length === 0 && !nodesLoadError ? (
          <GlassCard className="p-10 text-center text-sm text-muted md:col-span-2 xl:col-span-3">
            No nodes yet. Add your first compute node to start hosting services.
          </GlassCard>
        ) : null}
      </div>

      {/* Add node */}
      <Modal open={open} title="Add Node" onClose={() => setOpen(false)}>
        <form onSubmit={create} className="grid grid-cols-2 gap-4">
          <p className="col-span-2 text-xs text-muted">1. Enter your VPS details below. 2. Copy the generated installation command. 3. Run it on your compute VPS and check that both its heartbeat and command connection are verified.</p>
          <div className="col-span-2"><label className="label">Server provider</label><select className="input" value={provider} onChange={e => setProvider(e.target.value === "aws" ? "aws" : "vps")}><option value="vps">Normal VPS / dedicated server</option><option value="aws">AWS EC2</option></select><p className="mt-2 text-xs text-muted">{provider === "aws" ? "Use an existing Ubuntu or Debian EC2 instance. Reuse a dedicated compute security group for nodes in the same VPC: inbound TCP 7443 from the panel security group (or its verified private IP /32), and your approved game ports. Enter the EC2 public IPv4 and, if privately routed, its private IPv4. Connect via SSH or EC2 Instance Connect, then run the enrollment command. No AWS access keys are needed." : "Use an existing Ubuntu or Debian VPS. Allow TCP 7443 from the panel server and required customer service ports in the provider firewall. Connect over SSH and run the generated enrollment command."}</p></div>
          <div className="col-span-2"><label className="label" htmlFor="n-name">Node name</label><input id="n-name" name="name" required className="input" placeholder="minecraft-1" /></div>
          <div><label className="label" htmlFor="n-ip">Public / allocation IP</label><input id="n-ip" name="ip" required className="input" placeholder="103.45.67.89" autoComplete="off" /></div>
          <div><label className="label">AWS game load balancer DNS (optional)<input name="gameIngressHostname" className="input" placeholder="name.elb.region.amazonaws.com"/></label><p className="text-xs text-muted">Deploy and verify the AWS NLB first. This does not enable DDoS protection by itself.</p></div>
          <div><label className="label" htmlFor="n-private">Private agent IP (optional)</label><input id="n-private" name="agentPrivateIp" className="input" placeholder="10.0.1.20" autoComplete="off" /></div>
          {provider==="aws"&&<label className="col-span-2 flex items-center gap-2 text-sm"><input name="autoPublicIpSync" type="checkbox"/> Automatically synchronize EC2 public IP (requires private agent IP)</label>}
          <p className="col-span-2 text-xs text-muted">For a shared private network, enter the node’s private IPv4 here. Allow TCP 7443 only from the panel server. Customer allocations keep the public IP.</p>
          <details className="col-span-2"><summary className="cursor-pointer text-sm text-muted">Advanced connection settings (optional)</summary><div className="mt-3 grid grid-cols-2 gap-4"><div><label className="label" htmlFor="n-sshport">SSH port</label><input id="n-sshport" name="sshPort" type="number" min={1} max={65535} defaultValue={22} required className="input" /></div>
          <div><label className="label" htmlFor="n-sshuser">SSH user</label><input id="n-sshuser" name="sshUsername" defaultValue="ubuntu" required className="input" /></div>
          <div>
            <label className="label" htmlFor="n-os">Operating system</label>
            <select id="n-os" name="os" className="input"><option value="ubuntu">Ubuntu</option><option value="debian">Debian</option></select>
          </div>
          <div className="col-span-2"><label className="label" htmlFor="n-location">Location</label><input id="n-location" name="location" className="input" placeholder="Frankfurt, DE" /></div>
          </div></details><p className="col-span-2 text-xs text-muted">On the node VPS, run <code>nproc</code> for CPU, <code>free -m</code> for RAM, and <code>df -BG /</code> for disk. These are capacity limits, not values to guess.</p>
          <div className="col-span-2 rounded-xl border border-white/10 p-3 text-xs text-muted"><button type="button" className="btn-ghost w-full" onClick={async () => { try { await navigator.clipboard.writeText("echo CPU; nproc; echo RAM_MB; free -m | head -2; echo DISK_GB; df -BG /"); show("Hardware check command copied. Run it on the compute VPS.", "ok"); } catch { show("Clipboard unavailable. Use the commands above.", "err"); } }}>Copy hardware check command</button></div>
          <div><label className="label" htmlFor="n-cpu">CPU cores</label><input id="n-cpu" name="cpuCores" type="number" min={1} required className="input" /></div>
          <div><label className="label" htmlFor="n-ram">RAM (MB)</label><input id="n-ram" name="ramTotalMb" type="number" min={1024} required className="input" /></div>
          <div><label className="label" htmlFor="n-disk">Disk (GB)</label><input id="n-disk" name="diskTotalGb" type="number" min={10} required className="input" /></div>
          <div className="col-span-2"><button type="submit" disabled={creating} className="btn-primary w-full disabled:opacity-50">{creating ? "Registering node…" : "Register node & get installation command"}</button></div>
        </form>
      </Modal>

      {/* Enrollment token */}
      <Modal open={enroll !== null} title={`Enroll ${enroll?.name ?? ""}`} onClose={() => setEnroll(null)}>
        <p className="text-sm text-muted">Run this on the node (Ubuntu/Debian). The token is single-use and expires in 30 minutes.</p>
        <pre className="mt-4 overflow-x-auto rounded-xl border border-white/10 bg-black/60 p-4 font-mono text-xs leading-relaxed">{enrollCommand(enroll?.token ?? "", enroll?.forceReenroll === true)}</pre>
        <p className="mt-3 text-xs text-muted">Run the command on the separate node VPS, not on the panel VPS. Keep this command private: it contains a single-use token.</p>
        <button className="btn-ghost mt-4 w-full text-xs" onClick={() => void navigator.clipboard.writeText(enrollCommand(enroll?.token ?? "", enroll?.forceReenroll === true))}>Copy installation command</button>
        <p className="mt-3 text-xs text-muted">After installation, open this node’s Details, test the agent connection and use Quick game setup below to create DNS and allocations without visiting the Allocations page.</p>
      </Modal>

      {/* Node details */}
      <Modal open={detail !== null} title={`Node: ${detail?.name ?? ""}`} onClose={() => setDetail(null)}>
        {detail ? (
          <div className="space-y-4">
            <dl className="tnum grid grid-cols-2 gap-2 text-xs">
              <div className="glass-soft p-2.5"><dt className="text-muted">IP</dt><dd className="font-mono">{detail.ip}</dd></div>
              <div className="glass-soft p-2.5"><dt className="text-muted">SSH</dt><dd>{detail.sshUsername}@{detail.sshPort}</dd></div>
              <div className="glass-soft p-2.5"><dt className="text-muted">OS</dt><dd>{detail.os ?? "—"}</dd></div>
              <div className="glass-soft p-2.5"><dt className="text-muted">Location</dt><dd>{detail.location ?? "—"}</dd></div>
              <div className="glass-soft p-2.5"><dt className="text-muted">Capacity</dt><dd>{detail.cpuCores} cores · {GB(detail.ramTotalMb)} · {detail.diskTotalGb} GB</dd></div>
              <div className="glass-soft p-2.5"><dt className="text-muted">Status</dt><dd><NodeConnection connection={nodesLoadError ? undefined : detail.connection} /> {detail.maintenanceMode ? "· maintenance" : ""}</dd></div>
            </dl>

            {["owner","admin"].includes(role??"")&&<div className="glass-soft p-3 space-y-2"><h3 className="font-semibold">Agent update manager</h3><p className="text-xs text-muted break-all">Reported: {detail.lastHeartbeat?.agentVersion??"Unknown"} · target: {detail.agentTargetCommit??"Not set"}</p><form className="flex gap-2" onSubmit={e=>{e.preventDefault();void saveAgentTarget(detail._id);}}><input className="input min-w-0 flex-1" placeholder="Reviewed main commit SHA" value={agentTarget} onChange={e=>setAgentTarget(e.target.value)} required pattern="[a-f0-9]{40}"/><button className="btn-ghost text-xs">Set target</button></form>{detail.agentTargetCommit&&<><p className="text-xs text-muted">{detail.lastHeartbeat?.agentVersion===detail.agentTargetCommit?"Target confirmed by heartbeat":"Update pending — execute on this node"}</p><pre className="overflow-x-auto text-xs">sudo bash installer/upgrade-node.sh {detail.agentTargetCommit}</pre></>}</div>}
            {["owner","admin"].includes(role??"")&&<div className="glass-soft p-3"><h3 className="font-semibold">Disk quota capabilities</h3><p className="text-xs text-muted">New installs require verified XFS project quota and Docker layer limits when enabled on this agent. Existing containers must be migrated or recreated to enforce limits.</p><button className="btn-ghost text-xs" onClick={()=>void checkQuota(detail._id)}>Check quota configuration</button>{quota&&<p className="mt-2 text-xs">{quota.required?"Required":"Not required"} · {quota.configured?"XFS configuration verified":quota.status}</p>}</div>}
            {["owner","admin"].includes(role??"")&&<div className="glass-soft p-3"><h3 className="font-semibold">Maintenance console</h3><p className="text-xs text-muted">Audited, read-only commands. No arbitrary host shell.</p><div className="my-2 flex flex-wrap gap-2">{["uptime","memory","disk","containers"].map(action=><button key={action} className="btn-ghost text-xs" disabled={diagBusy} onClick={()=>void runDiagnostic(detail._id,action)}>{action}</button>)}</div><pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all text-xs" aria-live="polite">{diagBusy?"Running…":diagnostic}</pre></div>}
            <div className="glass-soft p-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-muted">Agent → panel heartbeat</span>
                <button className="btn-ghost !px-2 !py-0.5 text-[10px]" onClick={() => void refreshHealth()}>Refresh</button>
              </div>
              <p className="mt-1 text-muted">Latest heartbeat: {nodesLoadError ? "Refresh failed" : detail.lastHeartbeatAt ? new Date(detail.lastHeartbeatAt).toLocaleString() : "never"}</p>
              {health ? (
                <>
                  <p className="mt-1">{health.note}</p>
                  <p className="tnum mt-1 text-muted">
                    At last manual refresh — heartbeat age: {health.heartbeatAgeSeconds ?? "—"}s
                    {health.lastHeartbeat ? ` · CPU ${health.lastHeartbeat.cpuPercent?.toFixed(1) ?? "—"}% · RAM ${GB((health.lastHeartbeat.ramUsedBytes ?? 0) / 1024)} · ${health.lastHeartbeat.containersRunning ?? 0} containers · agent ${health.lastHeartbeat.agentVersion ?? "—"}` : ""}
                  </p>
                </>
              ) : null}
            </div>

            <div className="glass-soft p-3 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium">Panel → agent connection</span>
                {(role === "owner" || role === "admin") && <button className="btn-ghost text-xs" disabled={checkingAgent} onClick={() => void checkAgent()}>{checkingAgent ? "Testing…" : "Test agent connection"}</button>}
              </div>
              <p className="mt-1 text-muted">This verifies the management endpoint only, not the public game address.</p>
              <p className="mt-1 font-mono break-all">{detail.agentUrl ?? `https://${detail.agentPrivateIp || detail.ip}:7443`}</p>
              <p className="mt-1 text-muted">{nodesLoadError ? "Status refresh failed; connection not verified." : detail.connection?.note ?? "Connection not yet verified."}</p>
              <p className="mt-1 text-muted">Last check: {detail.connection?.checkedAt && !nodesLoadError ? new Date(detail.connection.checkedAt).toLocaleString() : "Not verified"}</p>
            </div>

            <div className="glass-soft p-3 text-xs">
              <p className="font-medium">Public address verification</p>
              <p className="mt-1 text-muted">Automatic IP sync: {detail.autoPublicIpSync===true?"Enabled":detail.autoPublicIpSync===false?"Disabled":"Managed pool default"}. Only authenticated EC2 metadata may change the public address; use managed DNS pools for automatic Cloudflare updates.</p>
              <p className="mt-1 text-muted">Configured IPv4: {detail.ip}</p>
              <p className="mt-1 text-muted">Observed IPv4: {nodesLoadError ? "Unavailable" : detail.connection?.observedPublicIp ?? "Unverified"}</p>
              <p className="mt-1 text-muted">Source: {nodesLoadError ? "Unavailable" : detail.connection?.publicIpSource === "aws-imdsv2" ? "EC2 instance metadata" : detail.connection?.publicIpSource === "https-egress" ? "HTTPS egress observation (NAT may differ)" : "Unavailable"}</p>
              <p className="mt-1 text-muted">{nodesLoadError ? "Status refresh failed." : detail.connection?.addressNote ?? "Public IP has not been verified."}</p>
            </div>
            <div className="glass-soft p-3 text-xs">
              <p className="mb-1 font-medium">Workloads ({workloads?.length ?? "…"})</p>
              {workloads?.length ? (
                <ul className="space-y-1">{workloads.map((w) => <li key={w._id} className="flex justify-between"><span>{w.name} <span className="text-muted">({w.type})</span></span><StatusBadge status={w.status} /></li>)}</ul>
              ) : <p className="text-muted">{workloads ? "No services on this node." : "Loading…"}</p>}
            </div>

            {(role==="owner"||role==="admin")&&<div className="glass-soft space-y-3 p-3 text-xs">
              <h3 className="font-medium">Quick game setup</h3>
              <p className="text-muted">Create a managed DNS-only node hostname and unused TCP allocations using the active Minecraft DNS zone in Settings. Existing ports are kept unchanged.</p>
              <form onSubmit={createGamePool} className="grid grid-cols-2 gap-2">
                <label className="label">First port<input name="start" type="number" min={1024} max={65535} defaultValue={4001} required className="input"/></label>
                <label className="label">Last port<input name="end" type="number" min={1024} max={65535} defaultValue={4050} required className="input"/></label>
                <button className="btn-primary col-span-2" disabled={poolBusy||nodesLoadError||detail.connection?.status!=="online"||detail.connection.publicIpStatus!=="matched"}>{poolBusy?"Creating…":"Create managed DNS & ports"}</button>
              </form>
              {(nodesLoadError||detail.connection?.status!=="online"||detail.connection.publicIpStatus!=="matched")&&<p className="text-amber-300">Verify the heartbeat, command connection and public IP first.</p>}
              {poolResult?.nodeId===detail._id&&<p role="status" className="break-all">{poolResult.created} created, {poolResult.skipped} existing kept. Hostname: {poolResult.hostname??"not configured"}. DNS may take time to propagate; allow the chosen TCP range in the node firewall. Existing allocations with incorrect domains must be corrected separately.</p>}
              <p className="text-muted">AWS: reuse the compute security group for additional nodes; never open TCP 7443 to all sources. This action does not modify AWS or UFW firewalls.</p>
            </div>}
            <div className="glass-soft p-3 text-xs">
              <p className="mb-1 font-medium">Allocations ({allocs?.length ?? "…"})</p>
              {allocs?.length ? (
                <ul className="tnum space-y-1 font-mono">{allocs.map((a) => <li key={a._id} className="flex justify-between"><span>{a.ip}:{a.port}/{a.protocol}</span><span className="text-muted">{a.serviceId && typeof a.serviceId === "object" ? a.serviceId.name ?? "in use" : "free"}</span></li>)}</ul>
              ) : <p className="text-muted">{allocs ? "No allocations." : "Loading…"}</p>}
            </div>

            <div className="flex flex-wrap gap-2">
              <button className="btn-ghost flex-1 text-xs" onClick={() => setEditOpen(true)}>Edit</button>
              <button className="btn-ghost flex-1 text-xs" onClick={() => void toggleMaintenance(detail)}>
                {detail.maintenanceMode ? "Exit maintenance" : "Maintenance"}
              </button>
              <button className="btn-ghost flex-1 text-xs" onClick={() => void revokeCredentials()}>Reconnect node</button>
              <button className="btn-danger flex-1 text-xs" onClick={() => void openDelete()}>Delete Node</button>
            </div>
          </div>
        ) : null}
      </Modal>

      {/* Edit node */}
      <Modal open={editOpen} title="Edit node" onClose={() => setEditOpen(false)}>
        {detail ? (
          <form onSubmit={saveEdit} className="grid grid-cols-2 gap-3">
            <div className="col-span-2"><label className="label" htmlFor="e-name">Name</label><input id="e-name" name="name" defaultValue={detail.name} className="input" /></div>
            <div><label className="label" htmlFor="e-ip">Public / allocation IP</label><input id="e-ip" name="ip" defaultValue={detail.ip} className="input" /></div>
            <div><label className="label">AWS game load balancer DNS (optional)<input name="gameIngressHostname" defaultValue={detail.gameIngressHostname??""} className="input" placeholder="name.elb.region.amazonaws.com"/></label><p className="text-xs text-muted">Only new bulk allocations use this hostname; existing allocations require migration.</p></div>
            <div><label className="label" htmlFor="e-private">Private agent IP (optional)</label><input id="e-private" name="agentPrivateIp" defaultValue={detail.agentPrivateIp ?? ""} className="input" placeholder="10.0.1.20" /></div>
            <label className="col-span-2 flex items-center gap-2 text-sm"><input name="autoPublicIpSync" type="checkbox" defaultChecked={detail.autoPublicIpSync??!!detail.agentPrivateIp}/> Automatically synchronize EC2 public IP (managed DNS pools only for DNS updates)</label>
            <p className="col-span-2 text-xs text-muted">Leave blank to use the public IP for agent calls. Changing this does not change customer allocations.</p>
            <div><label className="label" htmlFor="e-sshport">SSH port</label><input id="e-sshport" name="sshPort" type="number" defaultValue={detail.sshPort} className="input" /></div>
            <div><label className="label" htmlFor="e-sshuser">SSH user</label><input id="e-sshuser" name="sshUsername" defaultValue={detail.sshUsername} className="input" /></div>
            <div><label className="label" htmlFor="e-location">Location</label><input id="e-location" name="location" defaultValue={detail.location} className="input" /></div>
            <div><label className="label" htmlFor="e-cpu">CPU cores</label><input id="e-cpu" name="cpuCores" type="number" defaultValue={detail.cpuCores} className="input" /></div>
            <div><label className="label" htmlFor="e-ram">RAM (MB)</label><input id="e-ram" name="ramTotalMb" type="number" defaultValue={detail.ramTotalMb} className="input" /></div>
            <div><label className="label" htmlFor="e-disk">Disk (GB)</label><input id="e-disk" name="diskTotalGb" type="number" defaultValue={detail.diskTotalGb} className="input" /></div>
            <div className="col-span-2"><button className="btn-primary w-full">Save changes</button></div>
          </form>
        ) : null}
      </Modal>

      {/* Delete node — Safe / Force */}
      <Modal open={deleteOpen} title="Delete Node" onClose={() => setDeleteOpen(false)}>
        {detail ? (
          <div className="space-y-4">
            <div className="glass-soft p-3 text-xs">
              <p><span className="text-muted">Node:</span> <strong>{detail.name}</strong></p>
              <p><span className="text-muted">IP:</span> <span className="font-mono">{detail.ip}</span></p>
              <p><span className="text-muted">Type:</span> {detail.os ?? "—"} compute node</p>
              <p><span className="text-muted">Active workloads:</span> {deleteInfo?.workloads.length ?? "…"}</p>
              <p><span className="text-muted">Allocations in use:</span> {deleteInfo?.allocationsInUse ?? "…"}</p>
              {deleteInfo?.workloads.length ? (
                <p className="mt-1 text-warn">Affected services: {deleteInfo.workloads.map((w) => w.name).join(", ")}</p>
              ) : null}
            </div>

            <div className="space-y-2 text-sm">
              <label className={`block cursor-pointer rounded-xl p-3 ${deleteMode === "safe" ? "bg-white/10" : "glass-soft"}`}>
                <input type="radio" name="delmode" checked={deleteMode === "safe"} onChange={() => setDeleteMode("safe")} className="mr-2 accent-white" />
                <strong>Move to recycle bin</strong> — requires zero workloads and no in-use allocations. Retains the registration in maintenance mode until restored or permanently removed.
              </label>
              {role === "owner" ? (
                <label className={`block cursor-pointer rounded-xl p-3 ${deleteMode === "force" ? "bg-white/10" : "glass-soft"}`}>
                  <input type="radio" name="delmode" checked={deleteMode === "force"} onChange={() => setDeleteMode("force")} className="mr-2 accent-white" />
                  <strong>Force Delete (Owner only)</strong> — removes the registration even with workloads present.
                  Orphaned services are marked <em>suspended</em> for migration; allocations on this node are removed.
                  The remote machine is <strong>never</strong> wiped, and customer data/backups are untouched.
                </label>
              ) : null}
            </div>

            {deleteMode === "force" ? (
              <div className="space-y-3">
                <div>
                  <label className="label" htmlFor="del-confirm">Type the node name exactly: <span className="font-mono">{detail.name}</span></label>
                  <input id="del-confirm" className="input font-mono" value={confirmName} onChange={(e) => setConfirmName(e.target.value)} />
                </div>
                <div>
                  <label className="label" htmlFor="del-pass">Re-authenticate — your account password</label>
                  <input id="del-pass" type="password" className="input" value={reauthPassword} onChange={(e) => setReauthPassword(e.target.value)} autoComplete="current-password" />
                </div>
              </div>
            ) : null}

            <p className="text-[11px] leading-relaxed text-muted">
              Remote cleanup cannot be verified if the node is unreachable. This operation never wipes remote
              disks, deletes backups, or destroys VPS/VDS instances. The action is recorded permanently in the
              audit log with your account and a timestamp.
            </p>

            {deleteMode === "safe" && (!deleteInfo || deleteInfo.workloads.length > 0 || deleteInfo.allocationsInUse > 0) && <p className="text-sm text-amber-300" role="status">Safe Delete is unavailable until all workloads and in-use allocations are cleared. <a href="/admin/services" className="underline">Manage services</a>.</p>}
            <div className="flex gap-2">
              <button className="btn-ghost flex-1" onClick={() => setDeleteOpen(false)}>Cancel</button>
              <HoldToConfirm
                className="flex-1"
                disabled={busy || (deleteMode === "safe" && (!deleteInfo || deleteInfo.workloads.length > 0 || deleteInfo.allocationsInUse > 0)) || (deleteMode === "force" && (confirmName !== detail.name || !reauthPassword))}
                onConfirm={deleteNodeWithBody}
              >
                {busy ? "Deleting…" : deleteMode === "force" ? "Force Delete Node" : "Move to recycle bin"}
              </HoldToConfirm>
            </div>
          </div>
        ) : null}
      </Modal>

      {node}
    </div>
  );
}
