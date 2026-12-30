"use client";
import { confirmDeletion } from "@/components/action-confirmation";
import { smartSearch } from "@nimbus/shared";
import { useDebouncedValue } from "@/lib/use-debounced-value";

import Link from "next/link";
import { FormEvent, useEffect, useMemo, useState } from "react";
import { api, ApiError, currentUser } from "@/lib/api";
import { GlassCard, Modal, StatusBadge, Toast, useToast } from "@/components/glass";
import { AssignCustomerPicker } from "@/components/assign-customer-picker";

interface ServerTemplate {_id:string;name:string;type:string;softwareId:string;versionId:string;ramMb:number;diskGb:number;cpuPercent:number;durationDays?:number}
interface ServiceRow {
  _id: string;
  name: string;
  type: string;
  status: string;
  runtimeStatus?: string;
  ramMb: number;
  diskGb: number;
  ownerId: { _id: string; username: string } | string;
  nodeId: { _id: string; name: string } | string;
  expiresAt?: string;
  expiryPausedAt?: string | null;
  subscriptionStatus?: string;
  installationQueuedAt?: string;
  installationLeaseUntil?: string;
  deletionPending?: boolean;
  recycledAt?: string;
  expiryGraceUntil?: string;
  retentionStopVerifiedAt?: string;
  retentionError?: string;
  deletionReason?: "expiry" | "manual";
  deletionNextAttemptAt?: string;
  deletionLeaseUntil?: string;
  deletionError?: string;
  deletionAttempts?: number;
  activity?: { action: string; ok: boolean; detail?: string }[];
}

const deletionScheduled = (row: ServiceRow) => Boolean(row.deletionNextAttemptAt || (row.deletionLeaseUntil && Date.parse(row.deletionLeaseUntil) > Date.now()));

interface NodeOption {
  nodeId: string;
  name?: string;
  ramTotalMb: number;
  ramAllocatedMb: number;
  healthy: boolean;
}
interface SoftwareCatalogRow {
  _id: string; name: string; identifier: string; serviceTypes: string[]; enabled: boolean;
  installationConfig?: { method?: string; imageTemplate?: string };
}
interface SoftwareVersionRow {
  _id: string; version: string; publicationStatus: string; deprecated: boolean;
  compatible?: boolean; recommended?: boolean;
}
interface SoftwareVersionPage { items: SoftwareVersionRow[] }

export default function AdminServices() {
  const [services, setServices] = useState<ServiceRow[]>([]);
  const [search, setSearch] = useState("");
  const [recycleView,setRecycleView]=useState(false);
  const [selected,setSelected]=useState<string[]>([]);
  const [bulkBusy,setBulkBusy]=useState(false);
  const [bulkResult,setBulkResult]=useState("");
  const [templates,setTemplates]=useState<ServerTemplate[]>([]);
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [wizardLoading, setWizardLoading] = useState(false);
  const [nodeId, setNodeId] = useState("");
  const [users, setUsers] = useState<{ _id: string; username: string; role?: string }[]>([]);
  const [nodes, setNodes] = useState<NodeOption[]>([]);
  const [catalog, setCatalog] = useState<SoftwareCatalogRow[]>([]);
  const [catalogVersions, setCatalogVersions] = useState<SoftwareVersionRow[]>([]);
  const [serviceType, setServiceType] = useState("minecraft");
  const [vmBackend,setVmBackend]=useState<"native"|"proxmox"|"container">("proxmox");
  const [pveNodes,setPveNodes]=useState<{node:string}[]>([]);
  const [nativeNodes,setNativeNodes]=useState<{nodeId:string;name:string;templates:string[]}[]>([]);
  const [nativeNode,setNativeNode]=useState("");
  const [nativeLoading,setNativeLoading]=useState(false);
  const [nativeError,setNativeError]=useState("");
  const loadNative=async()=>{setNativeLoading(true);setNativeError("");setNativeNodes([]);setNativeNode("");try{const found=await api.get<{nodeId:string;name:string;templates:string[]}[]>("/virtual-machines/native/nodes");setNativeNodes(found);if(found.length===1)setNativeNode(found[0].nodeId);}catch(e){setNativeError(e instanceof Error?e.message:"Native KVM discovery failed");}finally{setNativeLoading(false);}};
  const [vmMode, setVmMode] = useState<"clone" | "attach">("clone");
  const [vmProviderReady, setVmProviderReady] = useState(false);
  const [vmTemplates, setVmTemplates] = useState<{vmid:number;name:string}[]>([]);
  const [vmLoading, setVmLoading] = useState(false);
  const [vmError, setVmError] = useState("");
  const loadVmProvider = async () => {
    setVmLoading(true); setVmProviderReady(false); setVmTemplates([]); setPveNodes([]); setVmError("");
    try {
      const provider = await api.get<{configured:boolean;templates:number[]}>("/virtual-machines/provider");
      if (!provider.configured) { setVmError("Connect a Proxmox KVM provider first."); return; }
      const [available,clusterNodes] = await Promise.all([api.get<{vmid:number;name:string}[]>("/virtual-machines/provider/templates"),api.get<{node:string}[]>("/virtual-machines/provider/nodes")]);
      setPveNodes(clusterNodes);
      setVmTemplates(available.filter(t => provider.templates.includes(t.vmid)));
      setVmProviderReady(true);
    } catch (e) { setVmError(e instanceof Error ? e.message : "Could not verify the VPS provider."); }
    finally { setVmLoading(false); }
  };
  const [exactVersion,setExactVersion]=useState("");
  const [softwareId, setSoftwareId] = useState("");
  const [versionId, setVersionId] = useState("");
  const [workingId, setWorkingId] = useState<string | null>(null);
  const { show, node } = useToast();

  const loadServices = async () => {
    const res = await api.get<{ items?: ServiceRow[] } | ServiceRow[]>("/services");
    setServices(Array.isArray(res) ? res : res.items ?? []);
  };
  const load = async () => {
    try {
      const results = await Promise.allSettled([loadServices(), api.get<{ items: { _id: string; username: string; role?: string }[] }>("/users")]);
      if (results[0].status === "rejected") throw results[0].reason;
      if (results[1].status === "fulfilled") setUsers((results[1].value.items ?? []).filter(u => u.role === "customer"));
    } catch (err) { show(err instanceof Error ? err.message : "Failed to load services", "err"); }
  };

  useEffect(() => { void load(); }, []);
  const hasQueuedWork = services.some(s => (s.recycledAt || s.expiryGraceUntil) && !s.retentionStopVerifiedAt || s.status === "installing" || s.installationQueuedAt || (s.deletionPending && deletionScheduled(s)));
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const res = await api.get<{items?:ServiceRow[]}|ServiceRow[]>("/services");
        if (active) setServices(Array.isArray(res) ? res : res.items ?? []);
      } catch { if (active) setServices(rows => rows.map(s => ({ ...s, runtimeStatus: "unverified" }))); }
      finally { if (active) timer = setTimeout(tick, hasQueuedWork ? 4000 : 10000); }
    };
    timer = setTimeout(tick, hasQueuedWork ? 4000 : 10000);
    return () => { active = false; clearTimeout(timer); };
  }, [hasQueuedWork]);

  const loadCatalogVersions = async (id: string) => {
    const page = await api.get<SoftwareVersionPage>("/software/" + id + "/versions?page=1&limit=100");
    const published = page.items.filter(item => item.publicationStatus === "published" && !item.deprecated && item.compatible !== false);
    setCatalogVersions(published);
    setVersionId((published.find(item => item.recommended) ?? published[0])?._id ?? "");
    return published;
  };

  const resolveExactVersion=async()=>{
    if(!softwareId||!exactVersion.trim())return;
    try{const row=await api.post<SoftwareVersionRow>(`/software/${softwareId}/resolve-version`,{version:exactVersion.trim()});
      setCatalogVersions(rows=>[row,...rows.filter(r=>r._id!==row._id)]);setVersionId(row._id);show("Official version verified","ok");
    }catch(e){show(e instanceof Error?e.message:"Version verification failed","err");}
  };
  const changeCatalogSoftware = async (id: string) => {
    setSoftwareId(id);
    setExactVersion("");
    setVersionId("");
    setCatalogVersions([]);
    if (!id) return;
    try { await loadCatalogVersions(id); }
    catch (err) { show(err instanceof Error ? err.message : "Could not load published versions", "err"); }
  };

  const changeServiceType = async (type: string) => {
    setServiceType(type);
    setExactVersion("");
    if (type === "vps") { setVmBackend("proxmox"); setVmMode("clone"); await loadVmProvider(); return; }
    const first = (type === "minecraft" ? catalog.find(item => item.enabled && item.identifier === "minecraft-vanilla" && item.installationConfig?.method === "docker-image-template") : undefined) ?? catalog.find(item => item.enabled && item.serviceTypes.includes(type) && item.installationConfig?.method === "docker-image-template");
    setSoftwareId(first?._id ?? "");
    setVersionId("");
    setCatalogVersions([]);
    if (first) {
      try { await loadCatalogVersions(first._id); }
      catch (err) { show(err instanceof Error ? err.message : "Could not load published versions", "err"); }
    }
  };

  const openWizard = async () => {
    setOpen(true);
    void api.get<ServerTemplate[]>("/operations/templates").then(setTemplates).catch(()=>setTemplates([]));
    setServiceType("minecraft");
    setExactVersion("");
    setWizardLoading(true);
    setNodes([]);
    setNodeId("");
    setCatalog([]);
    setCatalogVersions([]);
    setSoftwareId("");
    setVersionId("");
    try {
      const [nodeResult, softwareResult] = await Promise.allSettled([
        api.get<NodeOption[]>("/nodes/capacity"),
        api.get<SoftwareCatalogRow[]>("/software"),
      ]);
      const n = nodeResult.status === "fulfilled" ? nodeResult.value : [];
      const softwareRows = softwareResult.status === "fulfilled" ? softwareResult.value : [];
      setNodes(n);
      setNodeId(n.length === 1 ? n[0].nodeId : "");
      setCatalog(softwareRows);
      if (!n.length) show("No healthy compute nodes with recent heartbeats. Check Admin → Nodes and the node agent before assigning services.", "err");
      setServiceType("minecraft");
      const first = softwareRows.find(item => item.enabled && item.identifier === "minecraft-vanilla" && item.installationConfig?.method === "docker-image-template") ?? softwareRows.find(item => item.enabled && item.serviceTypes.includes("minecraft") && item.installationConfig?.method === "docker-image-template");
      setSoftwareId(first?._id ?? "");
      setVersionId("");
      setCatalogVersions([]);
      if (first) await loadCatalogVersions(first._id);
    } catch {
      show("Could not load node capacity or software catalog", "err");
    } finally { setWizardLoading(false); }
  };

  const recommendNode=async(form:HTMLFormElement|null)=>{
    if(!form)return;const fields=new FormData(form);const ram=Number(fields.get("ramMb")),disk=Number(fields.get("diskGb"));
    if(!Number.isInteger(ram)||ram<256||!Number.isInteger(disk)||disk<1){show("Enter valid RAM and disk requirements first","err");return;}
    try{const ranked=await api.get<NodeOption[]>(`/nodes/capacity?ramMb=${ram}&diskGb=${disk}`);if(!ranked.length){show("No healthy node can fit this request","err");return;}setNodes(ranked);setNodeId(ranked[0].nodeId);show("Best available node selected; review before assigning","ok");}catch(e){show(e instanceof Error?e.message:"Node recommendation failed","err");}
  };
  const applyTemplate=async(id:string,form:HTMLFormElement|null)=>{
    const template=templates.find(t=>t._id===id);if(!template||!form)return;
    const item=catalog.find(s=>s._id===template.softwareId&&s.enabled&&s.serviceTypes.includes(template.type));if(!item){show("Template software is unavailable","err");return;}
    setServiceType(template.type);setSoftwareId(template.softwareId);setExactVersion("");setVersionId("");
    for(const [key,value] of Object.entries({ramMb:template.ramMb,diskGb:template.diskGb,cpuPercent:template.cpuPercent,durationDays:template.durationDays??""})){const field=form.elements.namedItem(key);if(field instanceof HTMLInputElement)field.value=String(value);}
    try{const versions=await loadCatalogVersions(template.softwareId);if(versions.some(v=>v._id===template.versionId))setVersionId(template.versionId);else{setVersionId("");show("Template version unavailable; choose a published version","err");}}catch{show("Could not load template version","err");}
  };
  const saveTemplate=async(form:HTMLFormElement|null)=>{
    if(!form||!softwareId||!versionId){show("Select software and a published version first","err");return;}
    const name=window.prompt("Template name");if(!name?.trim())return;
    const f=new FormData(form);
    try{const row=await api.post<ServerTemplate>("/operations/templates",{name:name.trim(),type:serviceType,softwareId,versionId,ramMb:Number(f.get("ramMb")),diskGb:Number(f.get("diskGb")),cpuPercent:Number(f.get("cpuPercent")),...(f.get("durationDays")?{durationDays:Number(f.get("durationDays"))}:{})});setTemplates(t=>[...t,row]);show("Template saved","ok");}catch(e){show(e instanceof Error?e.message:"Template failed","err");}
  };
  const bulkAction=async(action:"restart"|"suspend"|"extend-plan")=>{
    if(bulkBusy||!selected.length||!confirm(`${action} ${selected.length} selected services?`))return;
    setBulkBusy(true);setBulkResult("");let ok=0;const failures:string[]=[];
    for(const id of selected){try{await api.post(`/services/${id}/${action==="restart"?"power/restart":action}`,{});ok++;}catch(e){failures.push(services.find(s=>s._id===id)?.name??id);}setBulkResult(`${ok+failures.length}/${selected.length} processed`);}
    setBulkResult(`${ok} confirmed · ${failures.length} failed${failures.length?": "+failures.join(", "):""}`);setSelected([]);setBulkBusy(false);await loadServices().catch(()=>{});
  };
  const assignOwner = async (serviceId: string, ownerId: string) => {
    try {
      await api.patch(`/services/${serviceId}/owner`, { ownerId });
      show("Service access updated", "ok");
      void load();
    } catch (err) {
      show(err instanceof Error ? err.message : "Could not update service access", "err");
      void load();
    }
  };

  const create = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (creating || wizardLoading) return;
    const f = new FormData(e.currentTarget);
    setCreating(true);
    try {
      if (serviceType === "vps") {
        if(vmBackend==="native"){
          const target=nativeNodes.find(n=>n.nodeId===f.get("nativeNodeId"));
          if(!target?.templates.includes(String(f.get("nativeTemplate")))){show("Choose a verified node and template","err");return;}
          await api.post("/virtual-machines/native/clone",{nodeId:target.nodeId,template:f.get("nativeTemplate"),name:String(f.get("name")).trim(),vmid:Number(f.get("vmid")),ownerId:f.get("ownerId")});
          setOpen(false);show("KVM clone requested. Check Virtual Machines for progress and guest setup.","ok");return;
        }
        if(vmBackend==="container"){
          const created=await api.post<ServiceRow>("/services/linux-container",{name:f.get("name"),ownerId:f.get("ownerId"),nodeId:f.get("containerNode"),version:f.get("ubuntuVersion"),ramMb:Number(f.get("containerRam")),diskGb:Number(f.get("containerDisk")),cpuPercent:Number(f.get("containerCpu"))});
          setOpen(false);show(created.status==="online"?"Linux container installed":"Container record created; check installation status.",created.status==="online"?"ok":"info");void loadServices();return;
        }
        if (!vmProviderReady || vmLoading) return;
        const templateId = Number(f.get("templateId"));
        if (vmMode === "clone" && !vmTemplates.some(t => t.vmid === templateId)) {
          show("Select an approved OS template.", "err"); return;
        }
        await api.post("/virtual-machines/" + vmMode, {
          ownerId: f.get("ownerId"), vmid: Number(f.get("vmid")), node: f.get("pveNode"),
          ...(vmMode === "clone" ? { name: String(f.get("name")).trim(), templateId } : {}),
        });
        setOpen(false);
        show(vmMode === "clone" ? "VPS clone requested. Check Virtual Machines for confirmation." : "Existing VPS assigned to customer.", "ok");
        return;
      }
      if (!nodes.length) {
        show("No healthy compute node available. Verify the node agent heartbeat under Admin → Nodes.", "err");
        return;
      }
      if (!softwareId || (!versionId && !(serviceType === "minecraft" && exactVersion.trim()))) {
        show("Choose a software version or enter an exact Minecraft version.", "err");
        return;
      }
      const chosenVersionId = serviceType === "minecraft" && exactVersion.trim()
        ? (await api.post<SoftwareVersionRow>(`/software/${softwareId}/resolve-version`, {version:exactVersion.trim()}))._id
        : versionId;
      const created = await api.post<ServiceRow>("/software/provision", {
        name: f.get("name"),
        type: f.get("type"),
        ownerId: f.get("ownerId"),
        nodeId: f.get("nodeId"),
        cpuPercent: Number(f.get("cpuPercent")),
        ramMb: Number(f.get("ramMb")),
        diskGb: Number(f.get("diskGb")),
        startupCommand: String(f.get("startupCommand") ?? "").split(/\r?\n/).map(value => value.trim()).filter(Boolean),
        softwareId,
        versionId: chosenVersionId,
        backgroundInstall: true,
        subdomain: serviceType==="minecraft" ? String(f.get("subdomain")||"").trim() || undefined : undefined,
        durationDays: f.get("durationDays") ? Number(f.get("durationDays")) : undefined,
      });
      setOpen(false);
      setServices(rows => rows.some(row => row._id === created._id) ? rows : [...rows, created]);
      if (created.status === "installing") show("Installation queued. Progress will update automatically.", "info");
      else if (created.status === "online") show("Service installed and container version verification completed.", "ok");
      else {
        const failure = [...(created.activity ?? [])].reverse().find(item => item.action === "install" && !item.ok);
        show(`Service record created, but installation failed: ${failure?.detail ?? "Check node-agent connectivity and operation history."}`, "err");
      }
      void load();
    } catch (err) {
      if (err instanceof ApiError && (err.status === 0 || err.status === 502 || err.status === 504)) {
        setOpen(false);
        show(serviceType === "vps" ? "VPS response interrupted. Check Virtual Machines and Proxmox before retrying." : "Creation response was interrupted. Check All Services before creating again.", "info");
        await load();
      } else show(err instanceof Error ? err.message : "Assignment failed", "err");
    } finally { setCreating(false); }
  };

  const updateExpiry = async (service: ServiceRow) => {
    const value = window.prompt("Set duration from today in days (1–3650). Leave blank for unlimited. Finite plans are deleted at expiry.", service.expiresAt ? String(Math.max(1, Math.ceil((new Date(service.expiresAt).getTime() - (service.expiryPausedAt?Date.parse(service.expiryPausedAt):Date.now())) / 86_400_000))) : "");
    if (value === null) return;
    const days = value.trim() === "" ? null : Number(value);
    if (days !== null && (!Number.isInteger(days) || days < 1 || days > 3650)) { show("Enter 1–3650 days or leave blank for unlimited", "err"); return; }
    setWorkingId(service._id);
    try { await api.patch(`/services/${service._id}/expiry`, { days }); show("Plan duration updated", "ok"); await loadServices(); }
    catch (err) { show(err instanceof Error ? err.message : "Duration update failed", "err"); }
    finally { setWorkingId(null); }
  };

  const extendPlan = async (service: ServiceRow) => {
    if (!confirm(`Extend ${service.name} by 31 days? Remaining time is preserved.`)) return;
    setWorkingId(service._id);
    try {
      const updated = await api.post<ServiceRow>(`/services/${service._id}/extend-plan`);
      setServices(rows => rows.map(row => row._id === updated._id ? {...row, expiresAt: updated.expiresAt, expiryPausedAt:updated.expiryPausedAt, subscriptionStatus:updated.subscriptionStatus} : row));
      show("Plan extended by 31 days", "ok");
    } catch(err) { show(err instanceof Error ? err.message : "Renewal failed", "err"); }
    finally { setWorkingId(null); }
  };

  const serviceAction = async (service: ServiceRow, action: "suspend" | "unsuspend" | "delete") => {
    if (action === "delete" ? !await confirmDeletion(service.recycledAt || service.deletionPending ? `Permanently remove "${service.name}" from the panel and delete its containers? Existing data directories are retained on the node.` : `Move "${service.name}" to the recycle bin? It will be stopped and its resources reserved until restored or permanently removed.`) : !window.confirm(`${action === "suspend" ? "Suspend" : "Unsuspend"} "${service.name}"?`)) return;
    setWorkingId(service._id);
    try {
      if (action === "delete") {
        if(!service.recycledAt && !service.deletionPending){await api.post(`/services/${service._id}/recycle`,{});show("Moved to recycle bin; verified stop scheduled","ok");return;}
        const result = await api.del<{ deleted:boolean; queued?:boolean }>(`/services/${service._id}`);
        if (result.deleted) { setServices(rows=>rows.filter(row=>row._id!==service._id)); show("Service deleted", "ok"); }
        else if (result.queued) { setServices(rows=>rows.map(row=>row._id===service._id?{...row,deletionPending:true,deletionNextAttemptAt:new Date().toISOString(),deletionError:undefined}:row)); show("Deletion queued; monitoring node confirmation", "info"); }
        else throw new Error("Deletion was not acknowledged");
      } else {
        await api.post(`/services/${service._id}/${action}`, {});
        show(`Service ${action === "suspend" ? "suspended" : "unsuspended"}`, "ok");
      }
    } catch (err) { show(err instanceof Error ? err.message : "Service operation failed", "err"); }
    finally { await load(); setWorkingId(null); }
  };

  const restoreRecycle=async(service:ServiceRow)=>{setWorkingId(service._id);try{await api.post(`/services/${service._id}/recycle/restore`,{});show("Restored as suspended. Renew if needed, then unsuspend.","ok");}catch(e){show(e instanceof Error?e.message:"Restore failed","err");}finally{await load();setWorkingId(null);}};

  const removeOrphan = async (service: ServiceRow) => {
    const confirmedId = window.prompt(`Owner recovery: only proceed after independently checking the compute host and confirming that the container nimbus-${service._id} and any previous upgrade containers are absent. This removes the panel record, not remote files. Type the exact service ID: ${service._id}`);
    if (confirmedId !== service._id) return;
    if (!await confirmDeletion("I verified that no container exists for this service and understand remote cleanup is not performed. Remove the record?")) return;
    setWorkingId(service._id);
    try { await api.post(`/services/${service._id}/remove-orphan`, { confirmedId, verifiedAbsent: true }); show("Orphan record removed; remote data retained", "ok"); await load(); }
    catch (err) { show(err instanceof Error ? err.message : "Recovery failed", "err"); }
    finally { setWorkingId(null); }
  };

  const retryInstall = async (service: ServiceRow) => {
    if (!window.confirm("Retry this failed installation without replacing an existing container?")) return;
    setWorkingId(service._id);
    try {
      const result = await api.post<ServiceRow>(`/services/${service._id}/retry-install`, { backgroundInstall: true });
      const failure = [...(result.activity ?? [])].reverse().find(item => item.action === "install" && !item.ok);
      setServices(rows => rows.map(row => row._id === result._id ? {...row, ...result} : row));
      if (result.status === "installing") show("Retry queued. Progress will update automatically.", "info");
      else show(result.status === "online" ? "Installation verified" : failure?.detail ?? "Installation failed", result.status === "online" ? "ok" : "err");
    } catch (err) { show(err instanceof Error ? err.message : "Retry failed", "err"); }
    finally { await load(); setWorkingId(null); }
  };

  const debouncedSearch=useDebouncedValue(search);
  const ownerNames=useMemo(()=>new Map(users.map(user=>[user._id,user.username])),[users]);
  const visibleServices=useMemo(()=>smartSearch(services.filter(service=>Boolean(service.recycledAt)===recycleView),debouncedSearch,service=>{
    const ownerId=typeof service.ownerId==="object"?service.ownerId?._id:service.ownerId;
    const owner=typeof service.ownerId==="object"?service.ownerId?.username:ownerId?ownerNames.get(ownerId):undefined;
    return [service.name,service._id,owner,ownerId];
  }),[services,ownerNames,debouncedSearch,recycleView]);

  const nodeName = (n: ServiceRow["nodeId"]) => (typeof n === "object" ? n?.name : "—");
  const ownerName = (o: ServiceRow["ownerId"]) => (typeof o === "object" ? o?.username : "—");

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">{recycleView?"Service recycle bin":"All Services"}</h1>
          <p className="mt-1 text-sm text-muted">Assign and manage every hosted service.</p>
        </div>
        <div className="flex flex-wrap gap-2"><button className="btn-ghost" onClick={()=>{setRecycleView(!recycleView);setSelected([]);}}>{recycleView?"Active services":`Recycle bin (${services.filter(s=>s.recycledAt).length})`}</button><Link className="btn-ghost" href="/admin/migration">Node migration</Link><Link className="btn-ghost" href="/admin/virtual-machines">Manage VPS</Link><button className="btn-primary" onClick={() => void openWizard()}>Assign Service</button></div>
      </header>

      <div className="flex flex-wrap items-center gap-2"><input type="search" className="input max-w-md" aria-label="Search services by name or owner" placeholder="Search service name or owner…" value={search} maxLength={150} onChange={event => setSearch(event.target.value)} /><button type="button" className="btn-ghost" onClick={() => setSearch("")} disabled={!search}>Clear</button><span className="text-xs text-muted">{visibleServices.length} of {services.length} services</span></div>
      {!recycleView&&selected.length>0&&<div className="flex flex-wrap items-center gap-2"><span className="text-sm">{selected.length} selected (maximum 20)</span><button className="btn-ghost" disabled={bulkBusy} onClick={()=>void bulkAction("restart")}>Restart selected</button><button className="btn-ghost" disabled={bulkBusy} onClick={()=>void bulkAction("suspend")}>Suspend selected</button><button className="btn-ghost" disabled={bulkBusy} onClick={()=>void bulkAction("extend-plan")}>Extend selected +31 days</button><button className="btn-ghost" disabled={bulkBusy} onClick={()=>setSelected([])}>Clear selection</button></div>}
      {bulkResult&&<p role="status" className="text-sm text-muted">{bulkResult}</p>}
      <GlassCard className="overflow-x-auto">
        <table className="w-full min-w-[720px] text-sm">
          <thead>
            <tr className="border-b border-white/10 text-left text-xs uppercase tracking-wider text-muted">
              <th className="px-3 py-3"><input type="checkbox" aria-label="Select visible services (up to 20)" disabled={bulkBusy||recycleView} checked={visibleServices.length>0&&visibleServices.slice(0,20).every(s=>selected.includes(s._id))} onChange={e=>setSelected(e.target.checked?visibleServices.slice(0,20).map(s=>s._id):[])}/></th>
              <th className="px-5 py-3 font-medium">Service</th>
              <th className="px-5 py-3 font-medium">Type</th>
              <th className="px-5 py-3 font-medium">Owner</th>
              <th className="px-5 py-3 font-medium">Node</th>
              <th className="px-5 py-3 font-medium">Resources</th>
              <th className="px-5 py-3 font-medium">Status</th>
              <th className="px-5 py-3 font-medium">Expires</th>
              <th className="px-5 py-3 font-medium">Actions</th>
            </tr>
          </thead>
          <tbody>
            {visibleServices.map((s) => (
              <tr key={s._id} className="border-b border-white/5 last:border-0 hover:bg-white/[0.03]">
                <td className="px-3 py-3"><input type="checkbox" aria-label={`Select ${s.name}`} disabled={bulkBusy||recycleView||(!selected.includes(s._id)&&selected.length>=20)} checked={selected.includes(s._id)} onChange={e=>setSelected(ids=>e.target.checked?[...ids,s._id]:ids.filter(id=>id!==s._id))}/></td>
                <td className="px-5 py-3 font-medium"><Link className="hover:underline" href={`/dashboard/services/${s._id}`}>{s.name}</Link></td>
                <td className="px-5 py-3 text-xs uppercase tracking-wider text-muted">{s.type}</td>
                <td className="px-5 py-3 text-muted">
                  <select className="input min-w-36 !py-1 text-xs" disabled={Boolean(s.recycledAt||s.deletionPending)} aria-label={`Assign ${s.name} to customer`} value={typeof s.ownerId === "object" ? s.ownerId?._id ?? "" : s.ownerId} onChange={(e) => void assignOwner(s._id, e.target.value)}>
                    {users.map((u) => <option key={u._id} value={u._id}>{u.username}</option>)}
                  </select>
                </td>
                <td className="px-5 py-3 text-muted">{nodeName(s.nodeId)}</td>
                <td className="tnum px-5 py-3 text-xs text-muted">
                  {s.ramMb} MB · {s.diskGb} GB
                </td>
                <td className="px-5 py-3">{s.recycledAt&&!s.deletionPending?<p className="text-xs text-amber-300">{s.retentionStopVerifiedAt?"Suspended in recycle bin":"Stop pending · node verification required"}</p>:null}{s.expiryGraceUntil&&!s.recycledAt?<p className="text-xs text-amber-300">Expiry grace until {new Date(s.expiryGraceUntil).toLocaleString()}</p>:null}{s.retentionError?<p className="text-xs text-amber-300">{s.retentionError}</p>:null}<StatusBadge status={s.deletionPending ? (s.deletionLeaseUntil && Date.parse(s.deletionLeaseUntil) > Date.now() ? "Deleting" : s.deletionNextAttemptAt ? "Deletion queued" : "Deletion needs attention") : s.runtimeStatus ?? (s.status === "online" ? "unverified" : s.status)} />{s.deletionPending&&s.deletionError&&<p className="mt-1 max-w-64 text-xs text-red-400">{s.deletionError}</p>}{s.deletionPending&&s.deletionAttempts ? <p className="text-xs text-muted">Attempts: {s.deletionAttempts}{s.deletionReason === "expiry" || s.deletionError?.startsWith("Minecraft DNS removal pending") ? " · auto-retry" : "/3"}</p>:null}{s.status === "installing" && <p className="text-xs text-muted">{s.installationLeaseUntil ? "Installing on node" : "Waiting for worker"}</p>}{s.status === "error" && !s.deletionPending && <details className="mt-1 max-w-56 text-xs"><summary className="cursor-pointer text-red-400">Installation details</summary><p className="mt-1 break-words text-muted">{[...(s.activity ?? [])].reverse().find(item => item.action === "install" && !item.ok)?.detail ?? "No installation diagnostic recorded."}</p></details>}</td>
                <td className="px-5 py-3 text-xs">{s.expiryPausedAt ? <span className="text-amber-300">Paused · {Math.max(0,Math.ceil((Date.parse(s.expiresAt??"")-Date.parse(s.expiryPausedAt))/3600000))} h left</span> : s.expiresAt ? new Date(s.expiresAt).toLocaleDateString() : "Unlimited"}</td>
                <td className="px-5 py-3"><div className="flex flex-wrap gap-2">{s.recycledAt?<><button className="btn-ghost text-xs" disabled={workingId===s._id||!s.retentionStopVerifiedAt||!!s.deletionPending} onClick={()=>void restoreRecycle(s)}>Restore</button><button className="btn-danger text-xs" disabled={workingId===s._id||!s.retentionStopVerifiedAt||Boolean(s.deletionPending&&deletionScheduled(s))} onClick={()=>void serviceAction(s,"delete")}>{s.deletionPending?"Retry removal":"Permanently remove"}</button></>:<><button disabled={workingId === s._id || !!s.deletionPending} className="btn-ghost text-xs" onClick={() => void updateExpiry(s)}>Plan duration</button>{s.expiresAt && <button disabled={workingId === s._id || !!s.deletionPending} className="btn-ghost text-xs" onClick={() => void extendPlan(s)}>+31 days</button>}<button disabled={workingId === s._id || !!s.deletionPending} className="btn-ghost text-xs" onClick={() => void serviceAction(s, s.subscriptionStatus === "suspended" ? "unsuspend" : "suspend")}>{s.subscriptionStatus === "suspended" ? "Unsuspend" : "Suspend"}</button><button disabled={workingId === s._id || Boolean(s.installationQueuedAt) || s.status === "installing" || Boolean(s.deletionPending && deletionScheduled(s))} className="btn-danger text-xs" onClick={() => void serviceAction(s, "delete")}>{s.deletionPending?(deletionScheduled(s)?"Deleting…":"Retry deletion"):"Recycle"}</button>{s.status === "error" && !s.deletionPending && !s.installationQueuedAt && <button disabled={workingId === s._id} className="btn-ghost text-xs" onClick={() => void retryInstall(s)}>Retry installation</button>}{currentUser()?.role === "owner" && ["error", "suspended", "offline"].includes(s.status) && <button disabled={workingId === s._id} className="btn-ghost text-xs" onClick={() => void removeOrphan(s)}>Recover orphan record</button>}</>}</div></td>
              </tr>
            ))}
            {visibleServices.length === 0 ? (
              <tr>
                <td colSpan={9} className="px-5 py-10 text-center text-muted">{debouncedSearch.trim() ? "No matching services" : "No services assigned yet"}</td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </GlassCard>

      <Modal open={open} title="Create a service" onClose={() => { if (!creating) setOpen(false); }}>
        <form onSubmit={create} className="grid grid-cols-2 gap-4">
          <p className="col-span-2 text-sm text-muted">Choose a customer, software and node. The recommended version is selected automatically. Review the resource limits, then create the service.</p>
          {wizardLoading && <p className="col-span-2 text-sm text-muted" role="status">Checking nodes and available software…</p>}
          {serviceType !== "vps" && !wizardLoading && !nodes.length && <p className="col-span-2 text-sm text-amber-300">No healthy node found. <a className="underline" href="/admin/nodes">Set up a compute node</a> first.</p>}
          <AssignCustomerPicker disabled={creating} />
          {(serviceType !== "vps" || vmBackend!=="proxmox" || vmMode === "clone") && <div>
            <label className="label" htmlFor="s-name">Service name</label>
            <input id="s-name" name="name" required className="input" placeholder={serviceType==="vps"?"ubuntu-vps":"mc-survival"} pattern={serviceType==="vps"?"[A-Za-z0-9][A-Za-z0-9-]{0,62}":undefined} />
          </div>}
          <div>
            <label className="label" htmlFor="s-type">Type</label>
            <select id="s-type" name="type" className="input" value={serviceType} onChange={event => void changeServiceType(event.target.value)}>
              <option value="minecraft">Minecraft</option>
              <option value="vps">VPS / Linux hosting</option>
              <option value="discord">Discord Bot</option>
              <option value="website">Website</option>
              <option value="backend">Backend</option>
              <option value="database">Database</option>
              <option value="mongodb">MongoDB</option>
              <option value="nodejs">Node.js Application</option>
              <option value="python">Python Application</option>
              <option value="lavalink">Lavalink</option>
              <option value="custom">Custom Application</option>
              <option value="docker">Docker</option>
            </select>
          </div>
          {serviceType!=="vps"&&<div className="col-span-2 space-y-2"><label className="label">Server template<select className="input" defaultValue="" disabled={creating||wizardLoading} onChange={e=>{void applyTemplate(e.target.value,e.target.form);}}><option value="">Choose a saved template…</option>{templates.map(t=><option key={t._id} value={t._id}>{t.name}</option>)}</select></label><button type="button" className="btn-ghost text-xs" disabled={creating||wizardLoading} onClick={e=>void saveTemplate(e.currentTarget.form)}>Save current configuration as template</button></div>}
          {serviceType === "vps" ? <div className="col-span-2 space-y-3">
            <label className="label">Provisioning provider<select className="input" value={vmBackend} onChange={e=>{const next=e.target.value as typeof vmBackend;setVmBackend(next);if(next==="native")void loadNative();if(next==="proxmox")void loadVmProvider();}} disabled={creating}><option value="native">1. Nimbus Node — native KVM</option><option value="proxmox">2. Proxmox cluster — KVM</option><option value="container">3. Nimbus Node — Linux container (Docker)</option></select></label>
            {vmBackend==="native"&&<div className="space-y-3">
              <p className="text-sm text-muted">Real KVM VM on a prepared Nimbus node. CPU, RAM and disk are inherited from a reviewed template; guest SSH/network access is configured separately.</p>
              {nativeLoading?<p role="status">Checking KVM nodes…</p>:nativeError?<p role="alert">{nativeError}</p>:!nativeNodes.length?<p className="text-amber-300 text-sm">No trusted KVM-enabled Nimbus nodes with approved OS templates. Prepare the node and install the updated agent first.</p>:<>
                <label className="label">Nimbus compute node<select name="nativeNodeId" className="input" required value={nativeNode} onChange={e=>setNativeNode(e.target.value)}><option value="">Select node</option>{nativeNodes.map(n=><option key={n.nodeId} value={n.nodeId}>{n.name}</option>)}</select></label>
                <label className="label">Approved OS template<select key={nativeNode} name="nativeTemplate" className="input" required defaultValue=""><option value="">Select template</option>{nativeNodes.find(n=>n.nodeId===nativeNode)?.templates.map(t=><option key={t}>{t}</option>)}</select></label>
                <label className="label">VM ID<input name="vmid" type="number" className="input" min={100} max={999999999} required /></label>
                <button className="btn-primary w-full" disabled={creating||!nativeNode}>{creating?"Cloning…":"Create KVM VPS"}</button>
              </>}
            </div>}
            {vmBackend==="container"&&<div className="space-y-3">
              <p className="text-sm text-amber-300">Shared-kernel Linux container, not a VM. No dedicated kernel, public IP or SSH is automatically provided. Files use the Nimbus file manager.</p>
              <label className="label">Nimbus compute node<select name="containerNode" className="input" required defaultValue=""><option value="">Select node</option>{nodes.map(n=><option key={n.nodeId} value={n.nodeId}>{n.name??n.nodeId}</option>)}</select></label>
              <label className="label">Linux image<select name="ubuntuVersion" className="input"><option value="24.04">Ubuntu 24.04 LTS</option><option value="22.04">Ubuntu 22.04 LTS</option></select></label>
              <label className="label">RAM (MiB)<input name="containerRam" className="input" type="number" min={256} max={262144} defaultValue={2048} required/></label>
              <label className="label">Disk (GiB)<input name="containerDisk" className="input" type="number" min={1} max={100000} defaultValue={10} required/></label>
              <label className="label">CPU (%)<input name="containerCpu" className="input" type="number" min={10} max={400} defaultValue={100} required/></label>
              <button className="btn-primary w-full" disabled={creating||!nodes.length}>{creating?"Installing…":"Create Linux container"}</button>
            </div>}
            {vmBackend==="proxmox"&&<>
            <p className="text-sm text-muted">Real KVM VM via Proxmox. CPU, RAM, disk and network come from the template.</p>
            {vmLoading && <p role="status">Checking Proxmox provider…</p>}
            {vmError && <p role="alert" className="text-sm text-amber-300">{vmError}</p>}
            <Link className="underline text-sm" href="/admin/virtual-machines">Configure provider / manage virtual machines</Link>
            {vmProviderReady && <>
              <label className="label">Provisioning method<select className="input" value={vmMode} onChange={e=>setVmMode(e.target.value as "clone"|"attach")}><option value="clone">Deploy an OS template</option><option value="attach">Assign an existing VM</option></select></label>
              <label className="label">Proxmox cluster node<select name="pveNode" className="input" required defaultValue=""><option value="">Choose node</option>{pveNodes.map(n=><option key={n.node} value={n.node}>{n.node}</option>)}</select></label>
              <label className="label">VM ID<input className="input" type="number" name="vmid" required min={100} max={999999999} step={1} placeholder="Unused ID for a new VM" /></label>
              {vmMode === "clone" && <label className="label">Approved operating system<select className="input" name="templateId" required defaultValue=""><option value="">Choose an OS (e.g. Ubuntu)</option>{vmTemplates.map(t=><option key={t.vmid} value={t.vmid}>{t.name} (#{t.vmid})</option>)}</select></label>}
              {vmMode==="clone" && !vmTemplates.length && <p className="text-sm text-amber-300">Create and approve an Ubuntu QEMU template in the provider settings first.</p>}
              <p className="text-xs text-muted">VM plan expiry is not managed by Docker service expiry. Cloning creates a new VM with the selected template; it does not overwrite another VM.</p>
              <button className="btn-primary w-full" disabled={creating || vmLoading || !pveNodes.length || (vmMode==="clone"&&!vmTemplates.length)}>{creating?"Submitting…":vmMode==="clone"?"Deploy VPS":"Assign VPS"}</button>
            </>}
            </>}
          </div> : <>
          <div className="col-span-2">
            <label className="label" htmlFor="s-node">Node (only healthy nodes with capacity are listed)</label>
            <select id="s-node" name="nodeId" required className="input" value={nodeId} onChange={event => setNodeId(event.target.value)}>
              <option value="">Select node…</option>
              {nodes.map((n) => (
                <option key={n.nodeId} value={n.nodeId}>
                  {n.name ?? n.nodeId.slice(-6)} — {((n.ramTotalMb - n.ramAllocatedMb) / 1024).toFixed(1)} GB RAM free
                </option>
              ))}
            </select>
            <button type="button" className="btn-ghost mt-2 text-xs" onClick={e=>void recommendNode(e.currentTarget.form)}>Recommend best node</button>
          </div>
          {serviceType === "minecraft" && <p className="col-span-2 text-xs text-muted">Java Minecraft automatically leases an available TCP port from the selected node. Create allocations (with optional DNS aliases) under Admin → Allocations before installing. Without a free port the server remains private.</p>}
          <div>
            <label className="label" htmlFor="s-ram">RAM (MB)</label>
            <input id="s-ram" name="ramMb" type="number" min={256} defaultValue={2048} required className="input" />
          </div>
          <div>
            <label className="label" htmlFor="s-disk">Disk (GB)</label>
            <input id="s-disk" name="diskGb" type="number" min={1} defaultValue={10} required className="input" />
          </div>
          <div>
            <label className="label" htmlFor="s-cpu">CPU (%)</label>
            <input id="s-cpu" name="cpuPercent" type="number" min={10} max={400} defaultValue={100} required className="input" />
          </div>
          {serviceType==="minecraft" && <div className="col-span-2"><label className="label" htmlFor="s-subdomain">Minecraft subdomain (optional)</label><input id="s-subdomain" name="subdomain" className="input" maxLength={63} pattern="[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?" placeholder="Optional custom name"/><p className="mt-1 text-xs text-muted">Leave blank to use the manually configured allocation hostname. Automatic port pools can generate a short address. Enter a name only if you want a custom DNS alias.</p></div>}
          <div className="col-span-2"><label className="label" htmlFor="s-duration">Plan duration (days, optional)</label><input id="s-duration" name="durationDays" type="number" min={1} max={3650} step={1} className="input" placeholder="Leave blank for unlimited" /><p className="mt-1 text-xs text-muted">Each day is 24 hours. Time pauses if the compute node goes offline. Finite services enter a seven-day recovery grace period at expiry, then the recycle bin.</p></div>
          <details className="col-span-2"><summary className="cursor-pointer text-sm text-muted">Advanced startup settings (optional)</summary><div className="mt-2">
            <label className="label" htmlFor="s-startup">Startup command (optional, one argument per line)</label>
            <textarea id="s-startup" name="startupCommand" rows={2} className="input" placeholder={"npm\nstart"} />
            <p className="mt-1 text-xs text-muted">Examples: npm then start, or python then app.py. Leave blank for software images that provide their own startup.</p>
          </div></details>
          <div className="col-span-2">
            <label className="label" htmlFor="s-software">Approved software</label>
            <select id="s-software" name="softwareId" className="input" value={softwareId} onChange={event => void changeCatalogSoftware(event.target.value)}>
              <option value="">Select installable software…</option>
              {catalog.filter(item => item.enabled && item.serviceTypes.includes(serviceType) && item.installationConfig?.method === "docker-image-template").map(item => <option key={item._id} value={item._id}>{item.name}</option>)}
            </select>
          </div>
          <div className="col-span-2">
            <label className="label" htmlFor="s-version">Version</label>
            <select id="s-version" name="versionId" className="input" value={versionId} onChange={event => {setVersionId(event.target.value);setExactVersion("");}} disabled={!softwareId}>
              <option value="">Select version…</option>
              {catalogVersions.map(item => <option key={item._id} value={item._id}>{item.version}{item.recommended ? " · Recommended" : ""}</option>)}
            </select>
            {serviceType==="minecraft"&&softwareId&&<div className="mt-2 flex gap-2"><input className="input flex-1" placeholder="Exact Minecraft version" value={exactVersion} onChange={e=>{setExactVersion(e.target.value);setVersionId("");}}/><button type="button" className="btn-ghost" disabled={!exactVersion.trim()} onClick={()=>void resolveExactVersion()}>Verify version</button></div>}
            {!catalogVersions.length ? <p className="mt-1 text-xs text-muted">{serviceType === "minecraft" ? "Enter an exact game version above to verify it automatically." : <>No published installable versions. <a className="underline" href="/admin/software">Add or publish a version</a> first.</>}</p> : null}
          </div>
          <div className="col-span-2">
            <button className="btn-primary w-full disabled:opacity-50" disabled={creating || wizardLoading || !nodes.length || !softwareId || (!versionId && !(serviceType === "minecraft" && exactVersion.trim()))}>{creating ? "Installing service… do not submit again" : "Create & install service"}</button>
          </div>
          </>}
        </form>
      </Modal>

      {node}
    </div>
  );
}

