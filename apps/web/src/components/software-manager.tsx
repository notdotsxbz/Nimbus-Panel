"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "@/lib/api";
import { GlassCard, useToast } from "@/components/glass";

type VersionOption = { _id: string; version: string; releaseName?: string; releaseDate?: string; recommended?: boolean; prerelease?: boolean; publicationStatus: string; compatibility?: string[]; architectures?: string[]; runtimeRequirements?: Record<string, unknown> };
type SoftwareOption = { software: { id: string; name: string; identifier: string; description: string; category: string; officialWebsite?: string; iconUrl?: string; supportedOperatingSystems?: string[]; supportedArchitectures?: string[]; requiredRuntime?: string; defaultVersion?: string; installable: boolean; autoPublish?:boolean }; versions: VersionOption[] };
type OptionsResponse = { serviceType: string; currentSoftware: string | null; currentVersion: string | null; lastSuccessfulUpdate?: string | null; options: SoftwareOption[] };
type Operation = { _id: string; requestedSoftware: string; requestedVersion: string; previousSoftware: string; previousVersion: string; status: string; progress: number; error?: string; warning?: string; createdAt: string; completedAt?: string };

export function SoftwareManager({ serviceId, serviceType }: { serviceId: string; serviceType: string }) {
  const [data, setData] = useState<OptionsResponse | null>(null);
  const [operations, setOperations] = useState<Operation[]>([]);
  const [softwareId, setSoftwareId] = useState("");
  const [versionId, setVersionId] = useState("");
  const [exact,setExact]=useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const { show, node } = useToast();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [options, history] = await Promise.all([
        api.get<OptionsResponse>("/software/for-service/" + serviceId),
        api.get<Operation[]>("/software/services/" + serviceId + "/operations"),
      ]);
      setData(options);
      setOperations(history);
      const usable = options.options.filter(item => item.software.installable && (item.versions.length || item.software.autoPublish));
      const first = usable.find(item => item.software.identifier === options.currentSoftware) ?? usable.find(item => item.software.identifier === "minecraft-vanilla") ?? usable[0];
      setSoftwareId(current => current || first?.software.id || "");
      setVersionId(current => current || (serviceType === "minecraft" && first?.software.autoPublish ? "" : (first?.versions.find(v => v.version === options.currentVersion) ?? first?.versions[0])?._id || ""));
    } catch (error) {
      show(error instanceof Error ? error.message : "Could not load software options", "err");
    } finally { setLoading(false); }
  }, [serviceId, serviceType, show]);

  useEffect(() => { void load(); }, [load]);
  useEffect(()=>{let active=true;let timer:ReturnType<typeof setTimeout>;const poll=async()=>{try{if(!document.hidden){const rows=await api.get<Operation[]>("/software/services/"+serviceId+"/operations");if(active)setOperations(rows);}}catch{}finally{if(active)timer=setTimeout(poll,5000);}};timer=setTimeout(poll,5000);return()=>{active=false;clearTimeout(timer);};},[serviceId]);

  const [official,setOfficial]=useState<string[]>([]);
  const [officialStatus,setOfficialStatus]=useState("");
  const selected = useMemo(() => data?.options.find(item => item.software.id === softwareId), [data, softwareId]);
  useEffect(()=>{
    setOfficial([]);setOfficialStatus("");
    if(serviceType!=="minecraft"||!selected?.software.autoPublish)return;
    let active=true;setOfficialStatus("Loading official versions…");
    void api.get<{versions:string[]}>(`/software/services/${serviceId}/official-versions/${softwareId}`).then(r=>{if(active){setOfficial(r.versions);setOfficialStatus("");}}).catch(()=>{if(active)setOfficialStatus("Official source unavailable. Retry by selecting the software again or enter an exact version.");});
    return()=>{active=false;};
  },[serviceId,softwareId,serviceType,selected?.software.autoPublish]);


  const resolve = async () => {
    if(!softwareId||!exact.trim())return;setBusy(true);
    try { const result=await api.post<VersionOption>(`/software/services/${serviceId}/resolve-version`,{softwareId,version:exact.trim()});await load();setVersionId(result._id);show("Official version verified","ok");}
    catch(e){show(e instanceof Error?e.message:"Version verification failed","err");}finally{setBusy(false);}
  };
  const change = async () => {
    if (!softwareId || (!versionId && !(selected?.software.autoPublish && exact.trim()))) return;
    if (serviceType === "minecraft" && !window.confirm("Change server software/version? A backup will be created first. Switching software or downgrading may be incompatible with existing worlds, plugins or mods.")) return;
    setBusy(true);
    try {
      const chosenVersionId = selected?.software.autoPublish && exact.trim() ? (await api.post<VersionOption>(`/software/services/${serviceId}/resolve-version`,{softwareId,version:exact.trim()}))._id : versionId;
      const response = await api.raw("/software/services/" + serviceId + "/change", {method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({softwareId,versionId:chosenVersionId})});
      const operation = await response.json() as Operation & {message?:string};
      if(!response.ok)throw new Error(operation.message??"Software upgrade failed");
      show("Upgrade completed and the new container was verified as running.", "ok");
      await load();
      setOperations(current => [operation, ...current.filter(item => item._id !== operation._id)]);
    } catch (error) {
      show(error instanceof Error ? error.message : "Software upgrade failed", "err");
      await load();
    } finally { setBusy(false); }
  };

  if (loading) return <GlassCard className="p-6 text-sm text-muted">Loading software catalog…</GlassCard>;

  return <div className="space-y-4">
    <GlassCard className="p-6">
      <h2 className="font-semibold">Software &amp; version</h2>
      {data?.lastSuccessfulUpdate ? <p className="mt-1 text-xs text-muted">Last successful update: {new Date(data.lastSuccessfulUpdate).toLocaleString()}</p> : null}
      <p className="mt-1 text-xs text-muted">Current software: <strong>{data?.currentSoftware || "Not recorded"}</strong> · Version: <strong>{data?.currentVersion || "Not recorded"}</strong></p>
      {["vps", "vds"].includes(serviceType.toLowerCase()) ? (
        <p className="mt-4 rounded-lg border border-amber-400/20 bg-amber-400/5 p-3 text-sm text-amber-100">VPS and VDS operating-system changes are restricted to authorized administrators. Customer OS controls are not available here.</p>
      ) : (
        <>
          <p className="mt-4 text-xs text-muted">Choose a supported server software and a listed version, or enter any exact Minecraft game version to verify it on demand. A local pre-update backup is created before the service container is replaced.</p>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-sm">Software
              <select className="input w-full" value={softwareId} disabled={busy} onChange={event => { setSoftwareId(event.target.value); setVersionId(""); setExact(""); }}>
                <option value="">Choose software…</option>
                {(data?.options ?? []).map(item => <option key={item.software.id} value={item.software.id} disabled={!item.software.installable || (item.versions.length === 0&&!item.software.autoPublish)}>{item.software.name}{!item.software.installable ? " (not installable yet)" : ""}</option>)}
              </select>
            </label>
            {!(serviceType==="minecraft" && selected?.software.autoPublish) && <label className="space-y-1 text-sm">Version
              <select className="input w-full" value={versionId} onChange={event => {setVersionId(event.target.value);setExact("");}} disabled={!selected || busy}>
                <option value="">Choose version…</option>
                {(selected?.versions ?? []).map(version => <option key={version._id} value={version._id}>{version.version}{version.releaseName ? " · " + version.releaseName : ""}{version.recommended ? " · Recommended" : ""}{version.prerelease ? " · Prerelease" : ""}</option>)}
              </select>
            </label>}
          </div>
          {serviceType==="minecraft"&&selected?.software.autoPublish&&<div className="mt-3 space-y-2"><label className="block text-sm">Official game versions<select className="input w-full mt-1" value={official.includes(exact)?exact:""} disabled={busy||!official.length} onChange={e=>{setExact(e.target.value);setVersionId("");}}><option value="">Choose official game version…</option>{official.map(v=><option key={v} value={v}>{v}</option>)}</select></label>{officialStatus&&<p className="text-xs text-muted">{officialStatus}</p>}<div className="flex gap-2">
            <input className="input flex-1" placeholder="Exact version (e.g. 1.21.4)" aria-label="Exact Minecraft version" value={exact} disabled={busy} onChange={e=>{setExact(e.target.value);setVersionId("");}}/>
            <button className="btn-ghost" disabled={busy||!exact.trim()} onClick={()=>void resolve()}>Verify &amp; select</button>
          </div></div>}
          {selected ? <div className="mt-3 rounded-lg border border-white/10 p-3 text-xs text-muted">
            {selected.software.description ? <p>{selected.software.description}</p> : null}
            {selected.software.officialWebsite ? <p className="mt-1"><a className="text-sky-300 underline" href={selected.software.officialWebsite} target="_blank" rel="noreferrer">Official website</a></p> : null}
            {selected.software.requiredRuntime ? <p className="mt-1">Required runtime: {selected.software.requiredRuntime}</p> : null}
            {selected.software.supportedOperatingSystems?.length ? <p className="mt-1">Supported OS: {selected.software.supportedOperatingSystems.join(", ")}</p> : null}
            {selected.software.supportedArchitectures?.length ? <p className="mt-1">Architectures: {selected.software.supportedArchitectures.join(", ")}</p> : null}
            {selected.versions.find(item => item._id === versionId)?.compatibility?.length ? <p className="mt-1">Version compatibility: {selected.versions.find(item => item._id === versionId)?.compatibility?.join(", ")}</p> : null}
            {selected.versions.find(item => item._id === versionId)?.architectures?.length ? <p className="mt-1">Version architectures: {selected.versions.find(item => item._id === versionId)?.architectures?.join(", ")}</p> : null}
            {selected.versions.find(item => item._id === versionId)?.runtimeRequirements ? <p className="mt-1">Runtime requirements: {JSON.stringify(selected.versions.find(item => item._id === versionId)?.runtimeRequirements)}</p> : null}
          </div> : null}
<button className="btn-primary mt-4" disabled={busy || !selected?.software.installable || (!versionId && !(selected?.software.autoPublish && exact.trim()))} onClick={() => void change()}>{busy ? "Backing up and upgrading…" : "Back up & change software/version"}</button>
          {!data?.options.some(item => item.software.installable && (item.versions.length || item.software.autoPublish)) && <p className="mt-3 text-xs text-muted">No supported software is currently available for this service type.</p>}
        </>
      )}
    </GlassCard>
    <GlassCard className="p-6">
      <h3 className="font-semibold">Software operation history</h3>
      <div className="mt-3 space-y-2">
        {operations.map(operation => <div key={operation._id} className="rounded-lg border border-white/10 p-3 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2"><strong>{operation.requestedSoftware} · {operation.requestedVersion}</strong><span className="text-xs text-muted">{operation.status} · {operation.progress}%</span></div>
          <p className="mt-1 text-xs text-muted">{operation.previousSoftware || "—"} {operation.previousVersion ? "· " + operation.previousVersion : ""} → {operation.requestedSoftware} · {new Date(operation.createdAt).toLocaleString()}</p>
          {operation.error ? <p className="mt-2 text-xs text-rose-300">{operation.error}</p> : null}{operation.warning ? <p className="mt-2 text-xs text-amber-300">{operation.warning}</p> : null}
        </div>)}
        {!operations.length && <p className="text-sm text-muted">No software changes recorded yet.</p>}
      </div>
    </GlassCard>
    {node}
  </div>;
}

