import test from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { INTRO_SESSION_SCRIPT, INTRO_SESSION_KEY, initializeIntroSession } from "../apps/web/src/lib/intro-session.ts";

const storage = () => {
  const data = new Map();
  return {getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,value)};
};
function page(sessionStorage, type="navigate") {
  const root = {dataset:{}};
  runInNewContext(INTRO_SESSION_SCRIPT, {document:{documentElement:root},sessionStorage,performance:{getEntriesByType:()=>[{type}]}});
  return root.dataset.nimbusIntro;
}

test("first tab opening plays; reload and subsequent documents in the tab skip",()=>{
  const tab = storage();
  assert.equal(page(tab),"play");
  assert.equal(tab.getItem(INTRO_SESSION_KEY),"1");
  assert.equal(page(tab,"reload"),"skip");
  assert.equal(page(tab),"skip");
  assert.equal(page(storage()),"play");
});
test("refresh skips even when session storage is unavailable or empty",()=>{
  const blocked={getItem(){throw Error("blocked")},setItem(){throw Error("blocked")}};
  assert.equal(page(blocked),"play");
  assert.equal(page(blocked,"reload"),"skip");
  assert.equal(page(storage(),"reload"),"skip");
});
test("pre-paint decision is stable if the script is evaluated twice in one document",()=>{
  const tab=storage(),root={dataset:{}};
  const context={document:{documentElement:root},sessionStorage:tab,performance:{getEntriesByType:()=>[{type:"navigate"}]}};
  runInNewContext(INTRO_SESSION_SCRIPT,context);
  runInNewContext(INTRO_SESSION_SCRIPT,context);
  assert.equal(root.dataset.nimbusIntro,"play");
});
test("hydration fallback preserves the pre-paint decision and agrees on full reload",()=>{
  const oldDoc=Object.getOwnPropertyDescriptor(globalThis,"document");
  const oldWindow=Object.getOwnPropertyDescriptor(globalThis,"window");
  const oldPerf=Object.getOwnPropertyDescriptor(globalThis,"performance");
  const tab=storage();
  try {
    const root={dataset:{}};
    Object.defineProperty(globalThis,"document",{configurable:true,value:{documentElement:root}});
    Object.defineProperty(globalThis,"window",{configurable:true,value:{sessionStorage:tab}});
    Object.defineProperty(globalThis,"performance",{configurable:true,value:{getEntriesByType:()=>[{type:"navigate"}]}});
    assert.equal(initializeIntroSession(),"play");
    assert.equal(initializeIntroSession(),"play");
    root.dataset={};
    assert.equal(initializeIntroSession(),"skip");
    root.dataset={};
    Object.defineProperty(globalThis,"performance",{configurable:true,value:{getEntriesByType:()=>[{type:"reload"}]}});
    assert.equal(initializeIntroSession(),"skip");
  }finally{
    for(const [key,desc] of [["document",oldDoc],["window",oldWindow],["performance",oldPerf]]) {
      if(desc) Object.defineProperty(globalThis,key,desc); else delete globalThis[key];
    }
  }
});

import { DEFAULT_INTRO, normalizeIntro, playIntro } from "../apps/web/src/lib/intro-config.ts";

test("bundled default retains original video audio; admin overrides still work",()=>{
  assert.deepEqual(normalizeIntro(null),DEFAULT_INTRO);
  assert.deepEqual(normalizeIntro({custom:false,videoUrl:"/media/logo_sliding_name.mp4",audioMode:"muted"}),DEFAULT_INTRO);
  assert.equal(normalizeIntro({...DEFAULT_INTRO,audioMode:"muted"}).audioMode,"muted");
  const custom={videoUrl:"/api/v1/portal/intro/media/video/id",custom:true,audioMode:"mp3",audioUrl:"/api/v1/portal/intro/media/audio/id"};
  assert.deepEqual(normalizeIntro(custom),custom);
});
test("audible autoplay is attempted first without switching to muted on success",async()=>{
  const states=[];
  const video={muted:true,play:async()=>{states.push(video.muted);}};
  assert.equal(await playIntro(video,true,()=>true),true);
  assert.deepEqual(states,[false]);
});
test("blocked sound immediately retries muted; cancellation prevents fallback",async()=>{
  const states=[];
  const video={muted:true,play:async()=>{states.push(video.muted);if(!video.muted)throw new Error("Autoplay blocked");}};
  assert.equal(await playIntro(video,true,()=>true),false);
  assert.deepEqual(states,[false,true]);
  states.length=0;
  await assert.rejects(playIntro(video,true,()=>false),/Autoplay blocked/);
  assert.deepEqual(states,[false]);
});
