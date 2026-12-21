import {test} from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const axios=require("axios");
const {minecraftRuntime,selectPaperDownload}=require("../apps/api/dist/modules/software/minecraft-runtime.js");
const digest="a".repeat(64);
const make=(version,kind="paper",id=17,channel="ALPHA")=>{
 const name=kind+"-"+version+"-"+id+".jar";
 return {id,channel,downloads:{"server:default":{name,url:"https://fill-data.papermc.io/v1/objects/"+digest+"/"+name,checksums:{sha256:digest}}}};
};
test("Paper build URL prefers stable exact version, supports release candidate names",()=>{
 const candidate=make("26.3-rc-3");
 assert.equal(selectPaperDownload([candidate],"PAPER","26.3-rc-3"),candidate.downloads["server:default"].url);
 const stable=make("1.21.4","paper",232,"STABLE");
 assert.equal(selectPaperDownload([make("1.21.4","paper",233),stable],"PAPER","1.21.4"),stable.downloads["server:default"].url);
 assert.throws(()=>selectPaperDownload([candidate],"PAPER","26.3"),/No verified downloadable/);
});
test("rejects spoofed download sources, mismatched version and checksum",()=>{
 const b=make("26.3-rc-3");
 for(const patch of [
   {url:b.downloads["server:default"].url.replace("fill-data.papermc.io","example.com")},
   {url:b.downloads["server:default"].url.replace("https:","http:")},
   {url:b.downloads["server:default"].url+"?foo=bar"},
   {checksums:{sha256:"b".repeat(64)}},
 ]){
  const altered={...b,downloads:{"server:default":{...b.downloads["server:default"],...patch}}};
  assert.throws(()=>selectPaperDownload([altered],"PAPER","26.3-rc-3"),/No verified downloadable/);
 }
 assert.throws(()=>selectPaperDownload([make("26.3-rc-2")],"PAPER","26.3-rc-3"),/No verified downloadable/);
 assert.throws(()=>selectPaperDownload([b],"FOLIA","26.3-rc-3"),/No verified downloadable/);
});
test("runtime resolves exact artifacts into provisioning/retry environment even when verification warmed cache",async()=>{
 const version="26.3-rc-3";
 const metadata="https://piston-meta.mojang.com/v1/packages/xyz/26.3-rc-3.json";
 const old=axios.get;
 let calls=0;
 axios.get=async url=>{
   calls++;
   if(url.includes("version_manifest_v2.json"))return {data:{versions:[{id:version,url:metadata,type:"snapshot"}]}};
   if(url===metadata)return {data:{id:version,javaVersion:{majorVersion:25},downloads:{server:{url:"https://piston-data.mojang.com/server.jar"}}}};
   if(url.includes("/projects/paper/"))return {data:[make(version)]};
   if(url.includes("/projects/folia/"))return {data:[make(version,"folia")]};
   if(url.includes("images.json"))return {data:[{tag:"java25"}]};
   assert.fail("unexpected URL "+url);
 };
 try{
  assert.equal(await minecraftRuntime(version,"PAPER"),"itzg/minecraft-server:java25");
  const count=calls;
  const env={TYPE:"PAPER",VERSION:"stale",PAPER_CUSTOM_JAR:"old.jar",PAPER_DOWNLOAD_URL:"https://bad.invalid",FOLIA_DOWNLOAD_URL:"old"};
  assert.equal(await minecraftRuntime(version,"PAPER",env),"itzg/minecraft-server:java25");
  assert.equal(calls,count);
  assert.equal(env.VERSION,version);
  assert.equal(env.PAPER_DOWNLOAD_URL,make(version).downloads["server:default"].url);
  assert.equal(env.PAPER_CUSTOM_JAR,undefined);
  assert.equal(env.FOLIA_DOWNLOAD_URL,undefined);
  const folia={TYPE:"FOLIA"};
  assert.equal(await minecraftRuntime(version,"FOLIA",folia),"itzg/minecraft-server:java25");
  assert.equal(folia.FOLIA_DOWNLOAD_URL,make(version,"folia").downloads["server:default"].url);
 }finally{axios.get=old;}
});
