"use client";
import {useEffect,useState} from "react";
import Link from "next/link";
import {api} from "@/lib/api";
import DriftWall from "@/components/react-bits/DriftWall";

export type PortalContent={terms:string;termsVersion:string;termsUpdatedAt?:string;links:{title:string;description:string;url:string}[];loginImages:string[]};
export function usePortalContent(){
  const [content,setContent]=useState<PortalContent>();const [error,setError]=useState("");
  useEffect(()=>{let active=true;const load=()=>api.get<PortalContent>("/portal/content").then(c=>{if(active){setContent(c);setError("");}}).catch(()=>{if(active)setError("Could not load panel settings. Please retry.");});void load();return()=>{active=false;};},[]);
  return {content,error};
}
export function TermsConsent({content,error,accepted,onChange}:{content?:PortalContent;error:string;accepted:string|undefined;onChange:(v:string|undefined)=>void}){
  if(error)return <p role="alert" className="text-xs text-amber-300">{error}</p>;
  if(!content)return <p className="text-xs text-muted">Loading terms…</p>;
  if(!content.termsVersion)return <Link href="/terms" className="text-xs text-muted underline">Terms and Conditions</Link>;
  return <label className="flex items-start gap-3 rounded-xl border border-white/10 bg-white/[.025] p-3 text-sm"><input type="checkbox" className="mt-1 h-4 w-4 accent-sky-400" checked={accepted===content.termsVersion} onChange={e=>onChange(e.target.checked?content.termsVersion:undefined)}/><span>I have read and agree to the <Link href="/terms" target="_blank" rel="noopener noreferrer" className="font-medium underline underline-offset-2">Terms and Conditions</Link>.</span></label>;
}
export const termsReady=(content:PortalContent|undefined,accepted:string|undefined)=>!!content&&(!content.termsVersion||accepted===content.termsVersion);
export function AuthArtwork({content}:{content?:PortalContent}){
  const images=content?.loginImages??[];const [motion,setMotion]=useState(false);
  useEffect(()=>{const media=window.matchMedia("(prefers-reduced-motion: reduce)");const wide=window.matchMedia("(min-width: 1024px)");const update=()=>setMotion(wide.matches&&!media.matches&&document.documentElement.dataset.animations!=="off");update();const observer=new MutationObserver(update);observer.observe(document.documentElement,{attributes:true,attributeFilter:["data-animations"]});media.addEventListener("change",update);wide.addEventListener("change",update);return()=>{observer.disconnect();media.removeEventListener("change",update);wide.removeEventListener("change",update);};},[]);
  return <aside className="relative hidden min-h-dvh overflow-hidden border-r border-white/10 bg-[#080f1c] lg:flex lg:flex-col lg:justify-end" aria-label="Nimbus hosting artwork">
    <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_25%_25%,#21486c,transparent_62%),radial-gradient(ellipse_at_100%_70%,#113c39,transparent_60%)]"/>
    {images.length>0&&(motion?<div className="absolute inset-0" aria-hidden><DriftWall items={Array.from({length:12},(_,i)=>({image:images[i%images.length],title:"",href:undefined}))} columns={4} tileWidth={252} tileHeight={164} gap={16} tilt={10} turn={-12} roll={-9} speed={22} dim={0.2} fade={0.2} parallax={0} lift={0} overlayColor="#080f1c" style={{height:"100%"}}/></div>:<div className="absolute inset-0 bg-cover bg-center" style={{backgroundImage:"url("+images[0]+")"}}/>)}
    {!images.length&&<div aria-hidden className="absolute inset-0 grid place-items-center"><div className="grid w-3/4 rotate-[-9deg] grid-cols-2 gap-5 opacity-80">{["Minecraft","Virtual machines","Backups","Applications","Domains","Monitoring"].map((name,i)=><div key={name} className={"grid aspect-[1.6] place-items-center rounded-3xl border border-white/15 text-lg font-medium shadow-2xl "+(i%2?"bg-[#173344]":"bg-[#1b2942]")}>{name}</div>)}</div></div>}
    <div className="relative z-10 bg-gradient-to-t from-[#080f1c] via-[#080f1c]/90 to-transparent px-10 pb-12 pt-32 xl:px-16"><p className="text-xs font-semibold uppercase tracking-[.22em] text-sky-300">Nimbus hosting</p><h2 className="mt-4 max-w-lg text-4xl font-semibold tracking-tight text-white xl:text-5xl">Your infrastructure, in focus.</h2><p className="mt-4 max-w-md text-sm leading-relaxed text-slate-300">Manage servers, monitor resources, and keep your worlds and applications running from one place.</p></div>
  </aside>;
}
export function PortalLinks({compact=false}:{compact?:boolean}){
  const {content,error}=usePortalContent();
  if(!content?.links.length&&compact)return null;
  return <div className="space-y-4">{!compact&&<><h1 className="text-2xl font-semibold">Useful links</h1><p className="text-sm text-muted">Official resources from your hosting provider.</p></>}
    {error&&!compact&&<p role="alert" className="text-sm text-muted">{error}</p>}
    {content&&!content.links.length&&!compact&&<p className="glass p-6 text-sm text-muted">No links have been published yet.</p>}
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{content?.links.map((link,i)=><article key={i} className="group relative flex min-h-44 flex-col overflow-hidden rounded-2xl border border-white/10 bg-white/[.055] p-5 transition hover:border-sky-300/50 hover:bg-sky-400/10"><span className="mb-4 text-sky-300" aria-hidden>↗</span><h2 className="break-words text-xl font-semibold">{link.title}</h2><p className="mt-1 line-clamp-3 flex-1 text-sm text-muted">{link.description}</p><a href={link.url} target="_blank" rel="noopener noreferrer" className="mt-4 inline-flex items-center gap-2 text-sm font-semibold text-sky-300">Visit <span aria-hidden>↗</span></a></article>)}</div>
  </div>;
}
export async function imageData(file:File,maxBytes=300000):Promise<string>{
  if(!["image/png","image/jpeg","image/webp"].includes(file.type)||file.size>12_000_000)throw Error("Choose a PNG, JPEG or WebP image under 12 MB");
  const img=await createImageBitmap(file);try{
    const canvas=document.createElement("canvas");const scale=Math.min(1,1200/Math.max(img.width,img.height));canvas.width=Math.max(1,Math.round(img.width*scale));canvas.height=Math.max(1,Math.round(img.height*scale));
    const ctx=canvas.getContext("2d");if(!ctx)throw Error("Image conversion unavailable");ctx.drawImage(img,0,0,canvas.width,canvas.height);
    for(let q=.92;q>=.25;q-=.12){const data=canvas.toDataURL("image/webp",q);if(data.length<Math.floor(maxBytes/3)*4)return data;}
    throw Error("Image cannot fit the upload limit; choose a smaller image.");
  }finally{img.close();}
}
