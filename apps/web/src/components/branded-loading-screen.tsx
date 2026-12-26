"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { NativeIntroAnimation } from "./native-intro-animation";
import { initializeIntroSession } from "@/lib/intro-session";

type Intro={videoUrl:string;custom:boolean;audioMode:"muted"|"video"|"mp3";audioUrl:string|null};
const MIN_VISIBLE_MS=3000;
const MAX_INTRO_MS=25000;
const NATIVE_INTRO_MS=4000;
const CUSTOM_START_TIMEOUT_MS=3500;
const DEFAULT:Intro={videoUrl:"",custom:false,audioMode:"muted",audioUrl:null};
export function BrandedLoadingScreen() {
  const [phase,setPhase]=useState<"initial"|"playing"|"fading"|"hidden">("initial");
  const [intro,setIntro]=useState<Intro>(DEFAULT);
  const nativeStarted=useRef<number|null>(null);
  const [sound,setSound]=useState(false);
  const [needsPlay,setNeedsPlay]=useState(false);
  const videoRef=useRef<HTMLVideoElement>(null);
  const audioRef=useRef<HTMLAudioElement>(null);
  const soundRef=useRef(false);
  const [hasFrame,setHasFrame]=useState(false);
  const visibleSince=useRef<number|null>(null);
  const finishTimer=useRef<number|null>(null);
  const finish=useCallback(()=>{
    if(finishTimer.current!==null){window.clearTimeout(finishTimer.current);finishTimer.current=null;}
    videoRef.current?.pause();audioRef.current?.pause();
    setPhase(previous=>previous==="hidden"||previous==="fading"?previous:"fading");
  },[]);
  // Wait for the first actual frame, not for the page or configuration request.
  const finishAfterMinimum=useCallback(()=>{
    if(finishTimer.current!==null)return;
    const elapsed=visibleSince.current===null?0:performance.now()-visibleSince.current;
    finishTimer.current=window.setTimeout(finish,Math.max(0,MIN_VISIBLE_MS-elapsed));
  },[finish]);
  useEffect(()=>{
    if(initializeIntroSession()==="skip"){setPhase("hidden");return;}
    const root=document.documentElement;
    const motion=window.matchMedia("(prefers-reduced-motion: reduce)");
    if(motion.matches){setPhase("hidden");return;}
    // First visit in this tab only. The vector intro is lightweight enough
    // for Low Bandwidth mode; never fetch media in that mode.
    let lowBandwidth=root.classList.contains("low-bandwidth");
    try{lowBandwidth=lowBandwidth||window.localStorage.getItem("nimbus.lowBandwidth")==="1";}catch{/* storage unavailable */}
    let live=true;
    let configSettled=false;
    const controller=new AbortController();
    const start=()=>{
      if(!live||configSettled)return;
      configSettled=true;
      setPhase(p=>p==="initial"?"playing":p);
    };
    const configTimer=window.setTimeout(()=>{controller.abort();start();},1200);
    const timer=window.setTimeout(finish,MAX_INTRO_MS);
    if(lowBandwidth){window.clearTimeout(configTimer);start();}
    else void fetch("/api/v1/portal/intro",{cache:"no-store",signal:controller.signal}).then(async response=>{
      if(!response.ok)return;
      const data=await response.json() as Intro;
      if(live&&!configSettled&&typeof data.videoUrl==="string"&&typeof data.custom==="boolean"&&["muted","video","mp3"].includes(data.audioMode))setIntro(data.custom?data:{...DEFAULT,audioMode:data.audioMode==="mp3"?"mp3":"muted",audioUrl:data.audioMode==="mp3"?data.audioUrl:null});
    }).catch(()=>{}).finally(()=>{window.clearTimeout(configTimer);start();});
    const reduce=(event:MediaQueryListEvent)=>{if(event.matches){videoRef.current?.pause();audioRef.current?.pause();setPhase("hidden");}};
    motion.addEventListener("change",reduce);
    return()=>{live=false;controller.abort();window.clearTimeout(configTimer);window.clearTimeout(timer);if(finishTimer.current!==null){window.clearTimeout(finishTimer.current);finishTimer.current=null;}motion.removeEventListener("change",reduce);};
  },[finish]);
  useEffect(()=>{
    if(phase!=="fading")return;
    const timer=window.setTimeout(()=>setPhase("hidden"),180);
    return()=>window.clearTimeout(timer);
  },[phase]);

  const completeNative=useCallback(()=>{
    if(nativeStarted.current!==null&&performance.now()-nativeStarted.current>=NATIVE_INTRO_MS-100)finish();
  },[finish]);
  useEffect(()=>{
    if(phase!=="playing"||intro.custom)return;
    nativeStarted.current=performance.now();
    // CSS animationend is the normal completion; timer also handles missing events.
    const timer=window.setTimeout(finish,NATIVE_INTRO_MS+200);
    return()=>{nativeStarted.current=null;window.clearTimeout(timer);};
  },[phase,intro.custom,finish]);
  useEffect(()=>{
    if(phase!=="playing"||!intro.custom||hasFrame)return;
    const timer=window.setTimeout(()=>{
      // Never wait indefinitely for a bad URL, a stalled upload or blocked autoplay.
      videoRef.current?.pause();audioRef.current?.pause();setIntro(DEFAULT);setNeedsPlay(false);setSound(false);soundRef.current=false;
    },CUSTOM_START_TIMEOUT_MS);
    return()=>window.clearTimeout(timer);
  },[phase,intro.custom,intro.videoUrl,hasFrame]);

  function startVideo(video:HTMLVideoElement){
    if(phase!=="playing"||video.ended||!video.paused)return;
    video.muted=!(soundRef.current&&intro.audioMode==="video");
    void video.play().catch(()=>{if(videoRef.current===video&&video.paused&&!video.error)setNeedsPlay(true);});
  }
  function handleVideoError(event:React.SyntheticEvent<HTMLVideoElement>){
    if(phase!=="playing"||event.currentTarget!==videoRef.current)return;
    if(finishTimer.current!==null){window.clearTimeout(finishTimer.current);finishTimer.current=null;}
    setHasFrame(false);visibleSince.current=null;
    audioRef.current?.pause();soundRef.current=false;setSound(false);setNeedsPlay(false);
    setIntro(DEFAULT);
  }
  function synchronizeAudio(){
    const video=videoRef.current,audio=audioRef.current;
    if(!soundRef.current||intro.audioMode!=="mp3"||!video||!audio||video.paused)return;
    if(Math.abs(audio.currentTime-video.currentTime)>.25)audio.currentTime=video.currentTime;
    void audio.play().catch(()=>{soundRef.current=false;setSound(false);});
  }
  function toggleSound(){
    const video=videoRef.current,audio=audioRef.current;
    if(!video&&(intro.custom||intro.audioMode!=="mp3"||!audio))return;
    const next=!soundRef.current;soundRef.current=next;setSound(next);
    if(intro.audioMode==="video"&&video){
      video.muted=!next;
      if(next)void video.play().catch(()=>{video.muted=true;soundRef.current=false;setSound(false);});
    }else if(intro.audioMode==="mp3"&&audio){
      if(next){audio.currentTime=video?.currentTime??Math.max(0,(performance.now()-(nativeStarted.current??performance.now()))/1000);void audio.play().catch(()=>{soundRef.current=false;setSound(false);});}
      else audio.pause();
    }
  }
  if(phase==="hidden")return null;
  return <div className="nimbus-video-loader" data-phase={phase}>
    <div className="nimbus-video-lockup" role="status" aria-live="polite">
      <span className="sr-only">Loading Nimbus</span>
      <div className={intro.custom?"nimbus-video-stage nimbus-custom-video":"nimbus-native-stage"} aria-hidden="true">
        {!intro.custom&&<NativeIntroAnimation onComplete={completeNative}/>}
        {intro.custom&&(phase==="playing"||(phase==="fading"&&hasFrame))&&<video key={intro.videoUrl} ref={videoRef} src={intro.videoUrl} width={1286} height={724} autoPlay muted={!(sound&&intro.audioMode==="video")} playsInline preload="auto" disablePictureInPicture
          onLoadedData={event=>startVideo(event.currentTarget)} onCanPlay={event=>startVideo(event.currentTarget)}
          onPlaying={event=>{if(event.currentTarget!==videoRef.current)return;if(visibleSince.current===null)visibleSince.current=performance.now();setHasFrame(true);setNeedsPlay(false);synchronizeAudio();}} onSeeked={synchronizeAudio} onPause={()=>audioRef.current?.pause()}
          onTimeUpdate={event=>{if(event.currentTarget===videoRef.current&&event.currentTarget.currentTime>=15)finishAfterMinimum();}} onEnded={event=>{if(event.currentTarget===videoRef.current)finishAfterMinimum();}} onError={handleVideoError}/>}
        {intro.custom&&!hasFrame&&<div className="nimbus-video-placeholder">NIMBUS</div>}
        {phase!=="initial"&&intro.audioMode==="mp3"&&intro.audioUrl&&<audio ref={audioRef} src={intro.audioUrl} preload="metadata"/>}
      </div>
      <div className="nimbus-video-powered">Powered by <strong>ASTREVONE</strong></div>
      {phase==="playing"&&needsPlay&&<button type="button" className="nimbus-video-play" onClick={()=>{if(videoRef.current)startVideo(videoRef.current);}}>Play intro</button>}
    </div>
    {phase==="playing"&&intro.audioMode!=="muted"&&<button type="button" className="nimbus-video-sound" aria-pressed={sound} onClick={toggleSound}>{sound?"Mute sound":"Enable sound"}</button>}
    <button type="button" className="nimbus-video-skip" onClick={finish}>Skip intro</button>
  </div>;
}
