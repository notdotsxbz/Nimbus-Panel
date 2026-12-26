"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { NativeIntroAnimation } from "./native-intro-animation";
import { initializeIntroSession } from "@/lib/intro-session";
import { DEFAULT_INTRO, type Intro, readIntroConfig, playIntro } from "@/lib/intro-config";

const MAX_INTRO_MS=20000;
const START_TIMEOUT_MS=4000;
const NATIVE_INTRO_MS=4000;

export function BrandedLoadingScreen() {
  const [phase,setPhase]=useState<"initial"|"playing"|"fading"|"hidden">("initial");
  const [intro,setIntro]=useState<Intro>(DEFAULT_INTRO);
  const [lowBandwidth,setLowBandwidth]=useState(false);
  const [sound,setSound]=useState(false);
  const [needsPlay,setNeedsPlay]=useState(false);
  const [hasFrame,setHasFrame]=useState(false);
  const videoRef=useRef<HTMLVideoElement>(null);
  const audioRef=useRef<HTMLAudioElement>(null);
  const audioEnabled=useRef(false);
  const finished=useRef(false);
  const attempt=useRef(0);

  const finish=useCallback(()=>{
    finished.current=true;attempt.current++;
    videoRef.current?.pause();audioRef.current?.pause();
    setPhase(previous=>previous==="hidden"||previous==="fading"?previous:"fading");
  },[]);

  useEffect(()=>{
    if(initializeIntroSession()==="skip"){setPhase("hidden");return;}
    const motion=window.matchMedia("(prefers-reduced-motion: reduce)");
    if(motion.matches){setPhase("hidden");return;}
    let low=document.documentElement.classList.contains("low-bandwidth");
    try{low=low||window.localStorage.getItem("nimbus.lowBandwidth")==="1";}catch{}
    let live=true;
    const timer=window.setTimeout(finish,MAX_INTRO_MS);
    if(low){setLowBandwidth(true);setPhase("playing");}
    else void readIntroConfig().then(data=>{
      if(live&&!finished.current){setIntro(data);setPhase("playing");}
    });
    const reduce=(event:MediaQueryListEvent)=>{if(event.matches){finish();setPhase("hidden");}};
    motion.addEventListener("change",reduce);
    return()=>{live=false;window.clearTimeout(timer);motion.removeEventListener("change",reduce);};
  },[finish]);

  useEffect(()=>{
    if(phase!=="fading")return;
    const timer=window.setTimeout(()=>setPhase("hidden"),180);
    return()=>window.clearTimeout(timer);
  },[phase]);
  useEffect(()=>{
    if(phase!=="playing"||!lowBandwidth)return;
    const timer=window.setTimeout(finish,NATIVE_INTRO_MS+100);
    return()=>window.clearTimeout(timer);
  },[phase,lowBandwidth,finish]);

  // Start as soon as the real video element commits, not after a fixed delay
  // or after downloading the complete file. Try the original soundtrack first.
  useEffect(()=>{
    const video=videoRef.current;
    if(phase!=="playing"||lowBandwidth||!video)return;
    const id=++attempt.current;
    const active=()=>attempt.current===id&&!finished.current&&videoRef.current===video;
    void playIntro(video,intro.audioMode==="video",active).then(audible=>{
      if(active()){setSound(intro.audioMode==="video"&&audible);setNeedsPlay(false);}
    }).catch(()=>{if(active()&&!video.error)setNeedsPlay(true);});
    return()=>{if(attempt.current===id)attempt.current++;};
  },[phase,lowBandwidth,intro.videoUrl,intro.audioMode]);
  useEffect(()=>{
    if(phase!=="playing"||lowBandwidth||hasFrame||needsPlay)return;
    const timer=window.setTimeout(finish,START_TIMEOUT_MS);
    return()=>window.clearTimeout(timer);
  },[phase,lowBandwidth,hasFrame,needsPlay,finish]);

  function synchronizeAudio(){
    const video=videoRef.current,audio=audioRef.current;
    if(!audioEnabled.current||intro.audioMode!=="mp3"||!video||!audio||video.paused)return;
    if(Math.abs(audio.currentTime-video.currentTime)>.25)audio.currentTime=video.currentTime;
    void audio.play().catch(()=>{audioEnabled.current=false;setSound(false);});
  }
  function enablePlayback(){
    const video=videoRef.current;if(!video)return;
    ++attempt.current;
    // A real click supplies the user activation required by strict browsers.
    video.muted=intro.audioMode!=="video";
    void video.play().then(()=>{setNeedsPlay(false);setSound(!video.muted);}).catch(()=>setNeedsPlay(true));
  }
  function toggleSound(){
    const video=videoRef.current,audio=audioRef.current;
    if(!video)return;
    ++attempt.current;
    if(intro.audioMode==="video"){
      video.muted=!video.muted;setSound(!video.muted);
      if(!video.muted)void video.play().catch(()=>{video.muted=true;setSound(false);});
    }else if(intro.audioMode==="mp3"&&audio){
      const next=!audioEnabled.current;audioEnabled.current=next;setSound(next);
      if(next){audio.currentTime=video.currentTime;void audio.play().catch(()=>{audioEnabled.current=false;setSound(false);});}
      else audio.pause();
    }
  }

  if(phase==="hidden")return null;
  return <div className="nimbus-video-loader" data-phase={phase}>
    <div className="nimbus-video-lockup" role="status" aria-live="polite">
      <span className="sr-only">Loading Nimbus</span>
      <div className={lowBandwidth?"nimbus-native-stage":"nimbus-video-stage nimbus-custom-video"} aria-hidden="true">
        {lowBandwidth&&<NativeIntroAnimation onComplete={finish}/>}
        {!lowBandwidth&&(phase==="playing"||phase==="fading")&&<video key={intro.videoUrl} ref={videoRef} src={intro.videoUrl} width={1920} height={1080} muted={intro.audioMode!=="video"} playsInline preload="auto" disablePictureInPicture
          onPlaying={event=>{if(event.currentTarget!==videoRef.current)return;setHasFrame(true);setNeedsPlay(false);if(intro.audioMode==="video")setSound(!event.currentTarget.muted);synchronizeAudio();}} onSeeked={synchronizeAudio} onPause={()=>audioRef.current?.pause()}
          onTimeUpdate={event=>{if(event.currentTarget.currentTime>=15)finish();}} onEnded={finish} onError={finish}/>}
        {!lowBandwidth&&!hasFrame&&<div className="nimbus-video-placeholder">NIMBUS</div>}
        {!lowBandwidth&&phase==="playing"&&intro.audioMode==="mp3"&&intro.audioUrl&&<audio ref={audioRef} src={intro.audioUrl} preload="metadata"/>}
      </div>
      <div className="nimbus-video-powered">Powered by <strong>ASTREVONE</strong></div>
      {phase==="playing"&&needsPlay&&<button type="button" className="nimbus-video-play" onClick={enablePlayback}>{intro.audioMode==="video"?"Play intro with sound":"Play intro"}</button>}
    </div>
    {phase==="playing"&&!lowBandwidth&&!needsPlay&&intro.audioMode!=="muted"&&<button type="button" className="nimbus-video-sound" aria-pressed={sound} onClick={toggleSound}>{sound?"Mute sound":"Enable sound"}</button>}
    <button type="button" className="nimbus-video-skip" onClick={finish}>Skip intro</button>
  </div>;
}
