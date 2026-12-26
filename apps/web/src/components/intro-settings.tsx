"use client";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { GlassCard } from "@/components/glass";
import { NativeIntroAnimation } from "./native-intro-animation";

type Settings={videoSource:"default"|"upload"|"url";videoUrl:string;audioMode:"muted"|"video"|"mp3";videoId?:string;audioId?:string};
const MAX=2*1024**3;
export function IntroSettingsCard(){
  const [settings,setSettings]=useState<Settings>();
  const [source,setSource]=useState<Settings["videoSource"]>("default");
  const [url,setUrl]=useState("");
  const [audio,setAudio]=useState<Settings["audioMode"]>("muted");
  const [busy,setBusy]=useState(false);
  const [previewKey,setPreviewKey]=useState(0);
  const [progress,setProgress]=useState<number|null>(null);
  const [notice,setNotice]=useState("");
  const [error,setError]=useState(false);
  function apply(next:Settings){setSettings(next);setSource(next.videoSource);setUrl(next.videoUrl);setAudio(next.audioMode);}
  useEffect(()=>{let active=true;api.get<Settings>("/portal/intro/settings").then(s=>{if(active)apply(s)}).catch(e=>{if(active){setError(true);setNotice(e.message)}});return()=>{active=false}},[]);
  async function upload(kind:"video"|"audio",file:File){
    setNotice("");setError(false);
    const extension=kind==="video"?".mp4":".mp3";
    if(!file.name.toLowerCase().endsWith(extension)||file.size<12||file.size>MAX){setError(true);setNotice("Choose a "+extension+" file no larger than 2 GB (2 GiB).");return;}
    if(!confirm("Publish this "+kind+" for all panel visitors? Only use media you own or have permission to share."))return;
    setBusy(true);setProgress(0);
    let session:string|undefined;
    try{
      const root="/portal/intro/uploads/"+kind;
      const started=await api.post<{id:string;chunkSize:number}>(root,{name:file.name,size:file.size});
      session=started.id;
      if(!Number.isSafeInteger(started.chunkSize)||started.chunkSize<1||started.chunkSize>16*1024**2)throw Error("Invalid upload configuration");
      for(let offset=0;offset<file.size;){
        const end=Math.min(offset+started.chunkSize,file.size);
        const response=await api.raw(root+"/"+session+"?offset="+offset,{method:"PUT",headers:{"content-type":"application/octet-stream"},body:file.slice(offset,end),signal:AbortSignal.timeout(180000)});
        const result=await response.json().catch(()=>({}));
        if(!response.ok)throw Error(result.message||"Upload failed ("+response.status+")");
        if(result.offset!==end)throw Error("Upload offset mismatch");
        offset=end;setProgress(Math.floor(100*offset/file.size));
      }
      const next=await api.post<Settings>(root+"/"+session+"/finish");session=undefined;apply(next);setNotice("Media uploaded and published.");
    }catch(e){
      if(session)await api.del("/portal/intro/uploads/"+kind+"/"+session).catch(()=>{});
      setError(true);setNotice(e instanceof Error?e.message:"Upload failed");
    }finally{setBusy(false);setProgress(null);}
  }
  async function save(){
    setBusy(true);setError(false);setNotice("");
    try{apply(await api.patch<Settings>("/portal/intro/settings",{videoSource:source,...(source==="url"?{videoUrl:url.trim()}:{}),audioMode:source==="default"&&audio==="video"?"muted":audio}));setNotice("Intro settings saved.");}
    catch(e){setError(true);setNotice(e instanceof Error?e.message:"Save failed");}finally{setBusy(false);}
  }
  const preview=source==="upload"&&settings?.videoId?"/api/v1/portal/intro/media/video/"+settings.videoId:source==="url"&&settings?.videoSource==="url"?settings.videoUrl:"";
  return <GlassCard className="space-y-4 p-6">
    <div><h2 className="font-semibold">Intro loading screen</h2><p className="mt-1 text-sm text-muted">Choose the built-in four-second crown ripple animation or a custom MP4. MP4 and MP3 files may each be up to 2 GB. Custom videos play for up to 15 seconds; sound requires visitor interaction.</p></div>
    <fieldset disabled={busy||!settings} className="space-y-4">
      <label className="block text-sm">Video source
        <select className="input mt-1 w-full" value={source} onChange={e=>{const value=e.target.value as Settings["videoSource"];setSource(value);if(value==="default"&&audio==="video")setAudio("muted");setPreviewKey(k=>k+1);}}>
          <option value="default">Built-in crown ripple (no video file)</option><option value="upload" disabled={!settings?.videoId}>Uploaded MP4</option><option value="url">Direct MP4 video link</option>
        </select>
      </label>
      <label className="block text-sm">Upload MP4 <input type="file" accept=".mp4,video/mp4" className="input mt-1 block w-full" onChange={e=>{const file=e.target.files?.[0];e.target.value="";if(file)void upload("video",file);}}/></label>
      {source==="url"&&<label className="block text-sm">Public HTTPS MP4 URL<input className="input mt-1 w-full" type="url" maxLength={2000} placeholder="https://example.com/intro.mp4" value={url} onChange={e=>setUrl(e.target.value)}/><span className="mt-1 block text-xs text-muted">Direct public MP4 only, not a YouTube page or a private signed link. The visitor's browser loads it from the external host.</span></label>}
      {source==="default"&&<div className="max-w-lg space-y-2"><div className="aspect-video rounded-xl bg-black overflow-hidden"><NativeIntroAnimation key={previewKey}/></div><button type="button" className="btn-secondary" onClick={()=>setPreviewKey(k=>k+1)}>Replay animation</button></div>}
      {preview&&<video key={preview} src={preview} controls playsInline preload="metadata" className="aspect-video w-full max-w-lg rounded-xl bg-black object-contain"/>}
      <label className="block text-sm">Intro audio
        <select className="input mt-1 w-full" value={audio} onChange={e=>setAudio(e.target.value as Settings["audioMode"])}>
          <option value="muted">Muted</option><option value="video" disabled={source==="default"}>Use the video's own audio</option><option value="mp3" disabled={!settings?.audioId}>Use uploaded MP3</option>
        </select>
      </label>
      <label className="block text-sm">Upload MP3 <input type="file" accept=".mp3,audio/mpeg" className="input mt-1 block w-full" onChange={e=>{const file=e.target.files?.[0];e.target.value="";if(file)void upload("audio",file);}}/></label>
      {settings?.audioId&&<audio controls preload="metadata" src={"/api/v1/portal/intro/media/audio/"+settings.audioId} className="w-full max-w-lg"/>}
      <button type="button" className="btn-primary" onClick={()=>void save()} disabled={busy||!settings||(source==="url"&&!url.trim())}>Save intro settings</button>
    </fieldset>
    {progress!==null&&<div role="status"><progress className="w-full" value={progress} max={100}/><p className="text-xs text-muted">{progress===100?"Validating and publishing media…":progress+"% uploaded"}</p></div>}
    {notice&&<p role={error?"alert":"status"} className={"text-sm "+(error?"text-red-300":"text-emerald-300")}>{notice}</p>}
  </GlassCard>;
}
