export const DEFAULT_INTRO_URL = "/media/intro-v3.mp4";
export const INTRO_CONFIG_TIMEOUT_MS = 800;

export type Intro = {videoUrl:string;custom:boolean;audioMode:"muted"|"video"|"mp3";audioUrl:string|null};
export const DEFAULT_INTRO: Intro = {videoUrl:DEFAULT_INTRO_URL,custom:false,audioMode:"video",audioUrl:null};

declare global {
  interface Window { __nimbusIntroConfig?: Promise<unknown>; }
}

/** Resolve configuration before hydration, only on a new visiting tab.
 * Media preload is a best-effort hint; unsupported browsers simply ignore it. */
export const INTRO_CONFIG_SCRIPT = `(function(){
  try {
    if(document.documentElement.dataset.nimbusIntro!=="play" || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    if(document.documentElement.classList.contains("low-bandwidth")) return;
    try { if(localStorage.getItem("nimbus.lowBandwidth")==="1") return; } catch(e){}
    var controller=new AbortController();
    var timer=setTimeout(function(){controller.abort()},${INTRO_CONFIG_TIMEOUT_MS});
    window.__nimbusIntroConfig=fetch("/api/v1/portal/intro",{cache:"no-store",signal:controller.signal})
      .then(function(r){return r.ok?r.json():null})
      .catch(function(){return null})
      .finally(function(){clearTimeout(timer)});
    window.__nimbusIntroConfig.then(function(data){
      var url=data&&data.custom&&typeof data.videoUrl==="string"?data.videoUrl:"${DEFAULT_INTRO_URL}";
      // Only preload same-origin assets; external custom media loads normally in video.
      if(url.charAt(0)==="/" && url.charAt(1)!=="/"){
        var link=document.createElement("link");link.rel="preload";link.as="video";link.href=url;document.head.appendChild(link);
      }
    }).catch(function(){});
  } catch(e){}
})();`;

export function normalizeIntro(data:unknown):Intro {
  if(!data || typeof data!=="object") return DEFAULT_INTRO;
  const item=data as Partial<Intro>;
  if(typeof item.custom!=="boolean" || !["muted","video","mp3"].includes(item.audioMode??"")) return DEFAULT_INTRO;
  const audioMode=item.audioMode!;
  // Old API versions reported the vector fallback as muted; use the new
  // bundled file and soundtrack until the upgraded API is available.
  if(!item.custom && item.videoUrl!==DEFAULT_INTRO_URL) return DEFAULT_INTRO;
  if(item.custom && (typeof item.videoUrl!=="string" || !item.videoUrl)) return DEFAULT_INTRO;
  return {custom:item.custom,videoUrl:item.custom?item.videoUrl!:DEFAULT_INTRO_URL,audioMode,audioUrl:audioMode==="mp3"&&typeof item.audioUrl==="string"?item.audioUrl:null};
}

export async function readIntroConfig():Promise<Intro> {
  try{
    const pending=window.__nimbusIntroConfig??fetch("/api/v1/portal/intro",{cache:"no-store",signal:AbortSignal.timeout(INTRO_CONFIG_TIMEOUT_MS)}).then(r=>r.ok?r.json():null);
    return normalizeIntro(await pending);
  }catch{return DEFAULT_INTRO;}
}

/** Try the real embedded soundtrack first. If policy blocks autoplay,
 * immediately retry muted rather than holding the visitor on a blank screen. */
export async function playIntro(video: Pick<HTMLVideoElement,"muted"|"play">, withSound:boolean, active:()=>boolean):Promise<boolean> {
  video.muted=!withSound;
  try{await video.play();}
  catch(error){
    if(!withSound||!active())throw error;
    video.muted=true;
    await video.play();
  }
  return !video.muted;
}
